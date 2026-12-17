// SSRF-guarded downloader used by the PWA export.
// - http/https only, DNS resolved and checked (also at connect time), every redirect hop re-checked
// - no credentials/cookies are ever sent or forwarded
// - per-request deadline, max redirects, max size
// Outcomes: ok | auth_required | not_found | too_large | timeout | blocked_type | ssrf_blocked | error
const dns = require('dns');
const net = require('net');
const http = require('http');
const https = require('https');
const path = require('path');
const axios = require('axios');
const async = require('async');
const fs = require('fs-extra');

const { normalizeUrl, normalizeContentType, assetLocalPath } = require('./urlUtils');

const DEFAULTS = {
  maxBytes: 50 * 1024 * 1024,
  maxCssBytes: 2 * 1024 * 1024,
  maxTotalBytes: 1024 * 1024 * 1024,
  timeoutMs: 30000,
  maxRedirects: 5,
  concurrency: 6,
  trustedHosts: [] // test hook only (e.g. ['127.0.0.1:4000']) - never set by the routes
};

const USER_AGENT = 'Laerdal-Adapt-PWA-Export/1.0';

const BLOCKED_CONTENT_TYPES = [
  'text/html', 'application/xhtml+xml', 'text/javascript', 'application/javascript',
  'application/x-javascript', 'application/ecmascript', 'application/x-msdownload',
  'application/x-msdos-program', 'application/x-executable', 'application/x-sh', 'application/wasm'
];

class SsrfError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SsrfError';
    this.code = 'ESSRF';
  }
}

/* ---------------------------------------------------------------- address checks */

const blockList = new net.BlockList();
[
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['224.0.0.0', 4], ['240.0.0.0', 4]
].forEach(([addr, prefix]) => blockList.addSubnet(addr, prefix, 'ipv4'));
[['fc00::', 7], ['fe80::', 10], ['ff00::', 8]].forEach(([addr, prefix]) => blockList.addSubnet(addr, prefix, 'ipv6'));
blockList.addAddress('::', 'ipv6');
blockList.addAddress('::1', 'ipv6');

function parseIPv6(addr) {
  let a = addr.split('%')[0].toLowerCase();
  const dotted = a.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) {
    const o = dotted[1].split('.').map(Number);
    a = a.slice(0, -dotted[1].length) + ((o[0] << 8) | o[1]).toString(16) + ':' + ((o[2] << 8) | o[3]).toString(16);
  }
  const halves = a.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - tail.length;
  if ((halves.length === 1 && missing !== 0) || missing < 0) return null;
  const groups = head.concat(new Array(halves.length === 2 ? missing : 0).fill('0'), tail);
  if (groups.length !== 8) return null;
  const bytes = [];
  for (const g of groups) {
    const n = parseInt(g, 16);
    if (Number.isNaN(n) || n < 0 || n > 0xffff) return null;
    bytes.push(n >> 8, n & 0xff);
  }
  return bytes;
}

/** True when the literal IP must not be contacted (unparseable = blocked). */
function isBlockedAddress(ip) {
  const clean = String(ip).replace(/^\[|\]$/g, '').split('%')[0];
  const family = net.isIP(clean);
  if (family === 4) return blockList.check(clean, 'ipv4');
  if (family === 6) {
    const b = parseIPv6(clean);
    if (!b) return true;
    const first12Zero = b.slice(0, 12).every(x => x === 0);
    const mapped = b.slice(0, 10).every(x => x === 0) && b[10] === 0xff && b[11] === 0xff;
    const nat64 = b[0] === 0 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b && b.slice(4, 12).every(x => x === 0);
    if (first12Zero || mapped || nat64) return isBlockedAddress(b.slice(12).join('.'));
    return blockList.check(clean, 'ipv6');
  }
  return true;
}

function makeLookup(trustedHosts) {
  const trustedNames = new Set((trustedHosts || []).map(h => String(h).split(':')[0].toLowerCase()));
  return (hostname, options, cb) => {
    if (typeof options === 'function') { cb = options; options = {}; }
    dns.lookup(hostname, Object.assign({}, options, { all: true }), (err, addrs) => {
      if (err) return cb(err);
      if (!trustedNames.has(String(hostname).toLowerCase())) {
        const bad = addrs.find(a => isBlockedAddress(a.address));
        if (bad) return cb(new SsrfError(`${hostname} resolves to a blocked address (${bad.address})`));
      }
      if (options && options.all) return cb(null, addrs);
      cb(null, addrs[0].address, addrs[0].family);
    });
  };
}

/**
 * Throws SsrfError when the URL must not be fetched. Resolves DNS for hostnames.
 */
async function assertUrlAllowed(urlString, { trustedHosts = [], lookup } = {}) {
  let u;
  try { u = new URL(urlString); } catch (e) { throw new SsrfError('Invalid URL'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new SsrfError(`Protocol ${u.protocol} is not allowed`);
  if (u.username || u.password) throw new SsrfError('URLs containing credentials are not allowed');
  if (trustedHosts.includes(u.host)) return u;
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) {
    if (isBlockedAddress(host)) throw new SsrfError(`Address ${host} is not allowed`);
    return u;
  }
  const resolve = lookup || ((h) => dns.promises.lookup(h, { all: true }));
  const addrs = await resolve(host);
  const list = Array.isArray(addrs) ? addrs : [addrs];
  if (!list.length) throw new SsrfError(`${host} did not resolve`);
  const bad = list.find(a => isBlockedAddress(a.address));
  if (bad) throw new SsrfError(`${host} resolves to a blocked address (${bad.address})`);
  return u;
}

/* ---------------------------------------------------------------- single fetch */

/**
 * Shared byte budget for one export. Bytes are charged chunk by chunk WHILE downloading (so concurrent
 * in-flight downloads cannot together overshoot the limit) and released again when a download fails.
 */
function createBudget(totalBytes) {
  let used = 0;
  return {
    take(n) {
      if (used + n > totalBytes) return false;
      used += n;
      return true;
    },
    release(n) { used = Math.max(0, used - n); },
    get used() { return used; },
    get remaining() { return totalBytes - used; }
  };
}

function consume(stream, { maxBytes, tmpFile, budget }) {
  return new Promise((resolve) => {
    let bytes = 0;
    let ended = false;
    let done = false;
    const chunks = [];
    const ws = tmpFile ? fs.createWriteStream(tmpFile) : null;
    const finish = (r) => {
      if (done) return;
      done = true;
      if (ws && !r.ok) ws.destroy();
      resolve(Object.assign({ charged: bytes }, r));
    };
    if (ws) ws.on('error', err => finish({ error: err }));
    stream.on('data', (chunk) => {
      if (done) return;
      if (budget && !budget.take(chunk.length)) {
        stream.destroy();
        return finish({ tooLarge: true, budgetExceeded: true, bytes });
      }
      bytes += chunk.length; // charged to the shared budget (if any)
      if (bytes > maxBytes) {
        stream.destroy();
        return finish({ tooLarge: true, bytes });
      }
      if (ws) {
        if (!ws.write(chunk)) {
          stream.pause();
          ws.once('drain', () => stream.resume());
        }
      } else {
        chunks.push(chunk);
      }
    });
    stream.on('end', () => {
      ended = true;
      if (ws) ws.end(() => finish({ ok: true, bytes }));
      else finish({ ok: true, bytes, buffer: Buffer.concat(chunks) });
    });
    stream.on('error', err => finish({ error: err }));
    stream.on('close', () => { if (!ended) finish({ error: new Error('Connection closed before the response completed') }); });
  });
}

/**
 * Fetch one URL with all guards.
 * @param {string} url
 * @param {object} [options] see DEFAULTS; plus `dest(info) => absolute file path` to stream to disk
 * @returns {Promise<{outcome:string, url:string, finalUrl?:string, status?:number, contentType?:string,
 *                    bytes?:number, buffer?:Buffer, file?:string, reason?:string}>}
 */
async function fetchResource(url, options = {}) {
  const o = Object.assign({}, DEFAULTS, options);
  const result = (outcome, extra) => Object.assign({ outcome, url }, extra);
  const lookup = makeLookup(o.trustedHosts);
  const httpAgent = new http.Agent({ lookup, keepAlive: false });
  const httpsAgent = new https.Agent({ lookup, keepAlive: false });
  const controller = new AbortController();
  let timedOut = false;
  let activeStream = null;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
    if (activeStream) activeStream.destroy();
  }, o.timeoutMs);

  let current = url;
  let tmpFile = null;
  try {
    for (let hop = 0; hop <= o.maxRedirects; hop++) {
      await assertUrlAllowed(current, o);
      const res = await axios.request({
        url: current,
        method: 'GET',
        responseType: 'stream',
        maxRedirects: 0,
        validateStatus: () => true,
        proxy: false,
        withCredentials: false,
        signal: controller.signal,
        httpAgent,
        httpsAgent,
        decompress: true,
        headers: { 'User-Agent': USER_AGENT, Accept: '*/*', 'Accept-Encoding': 'identity' }
      });
      activeStream = res.data;
      const status = res.status;

      if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
        res.data.destroy();
        if (hop === o.maxRedirects) return result('error', { status, reason: `Too many redirects (max ${o.maxRedirects})` });
        current = new URL(res.headers.location, current).href;
        continue;
      }
      if (status === 401 || status === 403) { res.data.destroy(); return result('auth_required', { status, finalUrl: current, reason: `HTTP ${status}` }); }
      if (status === 404 || status === 410) { res.data.destroy(); return result('not_found', { status, finalUrl: current, reason: `HTTP ${status}` }); }
      if (status < 200 || status >= 300) { res.data.destroy(); return result('error', { status, finalUrl: current, reason: `HTTP ${status}` }); }

      const contentType = normalizeContentType(res.headers['content-type']);
      if (BLOCKED_CONTENT_TYPES.includes(contentType)) {
        res.data.destroy();
        return result('blocked_type', { status, finalUrl: current, contentType, reason: `Content type ${contentType} is not allowed` });
      }
      const declared = parseInt(res.headers['content-length'], 10);
      if (!Number.isNaN(declared) && declared > o.maxBytes) {
        res.data.destroy();
        return result('too_large', { status, finalUrl: current, contentType, reason: `Content-Length ${declared} exceeds ${o.maxBytes}` });
      }
      if (o.budget && !Number.isNaN(declared) && declared > o.budget.remaining) {
        res.data.destroy();
        return result('too_large', { status, finalUrl: current, contentType, reason: 'Total download size budget exceeded' });
      }

      let file = null;
      if (typeof o.dest === 'function') {
        file = o.dest({ finalUrl: current, contentType });
        await fs.ensureDir(path.dirname(file));
        tmpFile = file + '.part';
      }
      const r = await consume(res.data, { maxBytes: o.maxBytes, tmpFile, budget: o.budget });
      if (!r.ok && o.budget) o.budget.release(r.charged); // nothing from a failed download stays in the package
      if (timedOut) { if (tmpFile) await fs.remove(tmpFile); return result('timeout', { finalUrl: current, reason: `Timed out after ${o.timeoutMs}ms` }); }
      if (r.tooLarge) {
        if (tmpFile) await fs.remove(tmpFile);
        const reason = r.budgetExceeded ? 'Total download size budget exceeded' : `Body exceeds ${o.maxBytes} bytes`;
        return result('too_large', { status, finalUrl: current, contentType, reason });
      }
      if (r.error) { if (tmpFile) await fs.remove(tmpFile); return result('error', { status, finalUrl: current, reason: r.error.message }); }
      if (file) { await fs.move(tmpFile, file, { overwrite: true }); tmpFile = null; }
      return result('ok', { status, finalUrl: current, contentType, bytes: r.bytes, buffer: r.buffer, file });
    }
    return result('error', { reason: 'Too many redirects' });
  } catch (err) {
    if (tmpFile) await fs.remove(tmpFile).catch(() => {});
    if (timedOut) return result('timeout', { reason: `Timed out after ${o.timeoutMs}ms` });
    if (err && (err.code === 'ESSRF' || (err.cause && err.cause.code === 'ESSRF'))) {
      return result('ssrf_blocked', { reason: err.message });
    }
    if (err && (err.code === 'ENOTFOUND' || (err.cause && err.cause.code === 'ENOTFOUND'))) {
      return result('not_found', { reason: 'Host could not be resolved' });
    }
    if (err && (err.code === 'ECONNABORTED' || err.code === 'ETIMEDOUT')) {
      return result('timeout', { reason: err.message });
    }
    return result('error', { reason: err && err.message ? err.message : String(err) });
  } finally {
    clearTimeout(timer);
    httpAgent.destroy();
    httpsAgent.destroy();
  }
}

/* ---------------------------------------------------------------- deduping downloader */

/**
 * @param {object} [options] DEFAULTS plus `root` (package folder; omit for a dry run that writes nothing)
 */
function createDownloader(options = {}) {
  const o = Object.assign({}, DEFAULTS, options);
  const cache = new Map(); // normalized url -> Promise<entry>
  const budget = o.budget || createBudget(o.maxTotalBytes);

  function download(rawUrl, { isCss = false } = {}) {
    const key = normalizeUrl(rawUrl) || String(rawUrl);
    if (cache.has(key)) return cache.get(key);
    const run = async () => {
      if (budget.remaining <= 0) {
        return { outcome: 'too_large', url: key, reason: 'Total download size budget exceeded' };
      }
      const asBuffer = isCss || !o.root;
      const res = await fetchResource(key, Object.assign({}, o, {
        budget,
        maxBytes: isCss ? Math.min(o.maxCssBytes, o.maxBytes) : o.maxBytes,
        dest: asBuffer ? undefined : ({ contentType }) => path.join(o.root, ...assetLocalPath(key, contentType).split('/'))
      }));
      if (res.outcome !== 'ok') return res;
      const localPath = assetLocalPath(key, res.contentType);
      const entry = Object.assign({}, res, { localPath });
      if (isCss) entry.text = res.buffer.toString('utf8');
      if (o.root && asBuffer) {
        const abs = path.join(o.root, ...localPath.split('/'));
        await fs.ensureDir(path.dirname(abs));
        await fs.writeFile(abs, res.buffer);
        entry.file = abs;
      }
      if (!isCss) delete entry.buffer;
      return entry;
    };
    const p = (async () => {
      try {
        return await run();
      } catch (e) {
        return { outcome: 'error', url: key, reason: e.message };
      }
    })();
    cache.set(key, p);
    return p;
  }

  /** Remote CSS text for the analyzer (cached, shared with downloadAll). */
  async function fetchCss(url) {
    const e = await download(url, { isCss: true });
    return { outcome: e.outcome, text: e.text, finalUrl: e.finalUrl, reason: e.reason };
  }

  /**
   * @param {{url:string,isCss?:boolean}[]} items unique-by-url is enforced here
   * @param {(done:number,total:number,entry:object)=>void} [onProgress]
   * @returns {Promise<Map<string, object>>} normalized url -> entry
   */
  async function downloadAll(items, onProgress) {
    const unique = new Map();
    items.forEach(i => { const k = normalizeUrl(i.url) || i.url; if (!unique.has(k)) unique.set(k, i); });
    const list = Array.from(unique.values());
    const results = new Map();
    let done = 0;
    await new Promise((resolve) => {
      async.eachLimit(list, o.concurrency, async (item) => {
        const entry = await download(item.url, { isCss: !!item.isCss });
        results.set(normalizeUrl(item.url) || item.url, entry);
        done++;
        if (onProgress) onProgress(done, list.length, entry);
      }, () => resolve());
    });
    return results;
  }

  return { download, downloadAll, fetchCss, cache, get totalBytes() { return budget.used; } };
}

module.exports = {
  fetchResource,
  createDownloader,
  createBudget,
  assertUrlAllowed,
  isBlockedAddress,
  SsrfError,
  DEFAULTS
};
