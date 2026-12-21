// Shared URL helpers for the PWA export (analyzer, downloader, rewriter).
// Pure functions only - no I/O.
const crypto = require('crypto');
const path = require('path');
const mime = require('mime');

// Extension -> asset type directory used in offline-assets/<type>/...
const TYPE_BY_EXT = {
  png: 'images', jpg: 'images', jpeg: 'images', gif: 'images', svg: 'images', webp: 'images',
  avif: 'images', ico: 'images', bmp: 'images',
  woff: 'fonts', woff2: 'fonts', ttf: 'fonts', otf: 'fonts', eot: 'fonts',
  mp4: 'media', webm: 'media', ogg: 'media', ogv: 'media', mp3: 'media', wav: 'media',
  m4a: 'media', aac: 'media', vtt: 'media', srt: 'media',
  pdf: 'documents', doc: 'documents', docx: 'documents', xls: 'documents', xlsx: 'documents',
  ppt: 'documents', pptx: 'documents', txt: 'documents',
  css: 'styles',
  json: 'data'
};

const EXT_BY_CONTENT_TYPE = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/svg+xml': 'svg',
  'image/webp': 'webp', 'image/avif': 'avif', 'image/x-icon': 'ico', 'image/vnd.microsoft.icon': 'ico',
  'font/woff': 'woff', 'font/woff2': 'woff2', 'font/ttf': 'ttf', 'font/otf': 'otf',
  'application/font-woff': 'woff', 'application/font-woff2': 'woff2',
  'application/vnd.ms-fontobject': 'eot',
  'video/mp4': 'mp4', 'video/webm': 'webm', 'audio/mpeg': 'mp3', 'audio/ogg': 'ogg',
  'audio/wav': 'wav', 'audio/mp4': 'm4a', 'text/vtt': 'vtt',
  'application/pdf': 'pdf', 'text/css': 'css', 'application/json': 'json'
};

// Matches absolute (http/https) and protocol-relative URLs inside arbitrary text.
const URL_TOKEN = new RegExp(
  '(?<![\\w:/.@-])(?:' +
  'https?:\\/\\/[^\\s"\'<>\\\\`]+' +
  '|' +
  '\\/\\/(?:[A-Za-z0-9-]+\\.)+[A-Za-z0-9-]+(?::\\d+)?(?:[\\/?#][^\\s"\'<>\\\\`]*)?' +
  ')', 'gi'); // schemes are case-insensitive (HTTP://...), like the analyzer's checks

function countChar(text, ch) {
  let n = 0;
  for (let i = 0; i < text.length; i++) if (text[i] === ch) n++;
  return n;
}

/**
 * Remove what belongs to the surrounding prose rather than the URL: trailing sentence punctuation and
 * closing parentheses that have no matching "(" inside the URL. "https://x.com/image(1).png" keeps its
 * balanced parentheses, "(see https://x.com/a.png)" loses the closing one.
 */
function trimToken(token) {
  let t = token;
  for (;;) {
    const next = t.replace(/[,;.!?:]+$/, '');
    if (next !== t) { t = next; continue; }
    if (t.endsWith(')') && countChar(t, ')') > countChar(t, '(')) { t = t.slice(0, -1); continue; }
    return t;
  }
}

/**
 * Find every absolute/protocol-relative URL token in a string. The single tokenizer shared by the analyzer
 * (JS scan) and the rewriter, so both agree on the exact URL string.
 * A URL that is a complete quoted value ("https://x/a(1).png" or 'https://...') is taken as is.
 * @returns {{raw: string, index: number}[]}
 */
function findUrlTokens(text) {
  const out = [];
  if (typeof text !== 'string' || text.length === 0) return out;
  URL_TOKEN.lastIndex = 0;
  let m;
  while ((m = URL_TOKEN.exec(text))) {
    const quote = m.index > 0 ? text[m.index - 1] : '';
    const wholeQuoted = (quote === '"' || quote === "'") && text[m.index + m[0].length] === quote;
    const raw = wholeQuoted ? m[0] : trimToken(m[0]);
    if (raw) out.push({ raw, index: m.index });
  }
  return out;
}

function isRemoteUrl(raw) {
  return typeof raw === 'string' && /^(https?:)?\/\//i.test(raw.trim());
}

/**
 * Parse + normalise a URL. Returns null for non http(s) URLs (data:, javascript:, mailto: ...).
 * - protocol-relative URLs are treated as https
 * - host is lower-cased, default ports dropped, dot segments resolved (WHATWG URL)
 * - #fragment is split off (kept separately so rewrites can re-attach it)
 * @param {string} raw
 * @param {string} [base] base URL for relative references
 * @returns {{url: string, fragment: string, host: string, hostname: string}|null}
 */
function parseUrl(raw, base) {
  if (typeof raw !== 'string') return null;
  try {
    let r = raw.trim().replace(/&amp;/g, '&');
    if (r.startsWith('//')) r = 'https:' + r;
    const u = base ? new URL(r, base) : new URL(r);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    const fragment = u.hash;
    u.hash = '';
    return { url: u.href, fragment, host: u.host, hostname: u.hostname };
  } catch (e) {
    return null;
  }
}

function normalizeUrl(raw, base) {
  const parsed = parseUrl(raw, base);
  return parsed ? parsed.url : null;
}

function sha1Short(value) {
  return crypto.createHash('sha1').update(String(value)).digest('hex').slice(0, 10);
}

function sanitizeSegment(value, max = 60) {
  return String(value || '')
    .replace(/[^A-Za-z0-9._-]/g, '_')
    .replace(/^\.+/, '_')
    .slice(0, max);
}

function getExt(url) {
  try {
    const p = new URL(url).pathname;
    const ext = path.posix.extname(p).replace('.', '').toLowerCase();
    return /^[a-z0-9]{1,8}$/.test(ext) ? ext : '';
  } catch (e) {
    return '';
  }
}

function isDownloadableExt(ext) {
  return Object.prototype.hasOwnProperty.call(TYPE_BY_EXT, ext);
}

// Extensions that mean "this is a web page / script / archive", never a probe-worthy asset.
const PAGE_EXTS = new Set(['html', 'htm', 'xhtml', 'php', 'asp', 'aspx', 'jsp', 'cfm', 'js', 'mjs', 'cjs', 'zip']);

/**
 * True for a URL whose extension cannot tell us the asset type (none, or an unknown one such as
 * Brandfolder's ".auto"). The downloader decides by the response Content-Type instead.
 */
function isAmbiguousExt(ext) {
  return !isDownloadableExt(ext) && !PAGE_EXTS.has(ext);
}

function normalizeContentType(contentType) {
  return String(contentType || '').split(';')[0].trim().toLowerCase();
}

/**
 * Layout: offline-assets/<type>/<host>/<sha1-10>-<name>.<ext>  (posix, relative to package root)
 */
function assetLocalPath(normalizedUrl, contentType) {
  const u = new URL(normalizedUrl);
  const urlExt = getExt(normalizedUrl);
  const ct = normalizeContentType(contentType);
  let ext = urlExt;
  // An unknown URL extension (e.g. ".auto") says nothing about the file: trust the Content-Type.
  if (!isDownloadableExt(ext)) {
    const fromType = EXT_BY_CONTENT_TYPE[ct] || (ct && ct !== 'application/octet-stream' ? mime.getExtension(ct) : null);
    if (fromType && /^[a-z0-9]{1,8}$/.test(fromType)) ext = fromType;
  }
  const type = TYPE_BY_EXT[ext] || 'other';
  if (!ext) ext = 'bin';
  const host = sanitizeSegment(u.hostname + (u.port ? '_' + u.port : ''), 80) || 'unknown-host';
  let base = path.posix.basename(u.pathname);
  try { base = decodeURIComponent(base); } catch (e) { /* keep encoded */ }
  base = base.replace(new RegExp('\\.' + ext + '$', 'i'), '');
  if (urlExt && urlExt !== ext) base = base.replace(new RegExp('\\.' + urlExt + '$', 'i'), '');
  const name = sanitizeSegment(base) || 'file';
  return ['offline-assets', type, host, `${sha1Short(normalizedUrl)}-${name}.${ext}`].join('/');
}

/**
 * Extract url(...) and @import references from CSS text.
 * @returns {{raw: string, start: number, end: number, isImport: boolean}[]}
 */
function extractCssUrls(original) {
  const out = [];
  if (typeof original !== 'string') return out;
  // mask comments (length-preserving) so positions still index the original text
  const text = original.replace(/\/\*[\s\S]*?\*\//g, m => ' '.repeat(m.length));
  const urlRe = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s"']+))\s*\)/gid;
  let m;
  while ((m = urlRe.exec(text))) {
    const g = m[1] !== undefined ? 1 : (m[2] !== undefined ? 2 : 3);
    const [start, end] = m.indices[g];
    const before = text.slice(Math.max(0, m.index - 20), m.index);
    out.push({ raw: m[g], start, end, isImport: /@import\s*$/i.test(before) });
  }
  const importRe = /@import\s+(?:"([^"]+)"|'([^']+)')/gid;
  while ((m = importRe.exec(text))) {
    const g = m[1] !== undefined ? 1 : 2;
    const [start, end] = m.indices[g];
    out.push({ raw: m[g], start, end, isImport: true });
  }
  return out.sort((a, b) => a.start - b.start);
}

module.exports = {
  TYPE_BY_EXT,
  EXT_BY_CONTENT_TYPE,
  findUrlTokens,
  isRemoteUrl,
  parseUrl,
  normalizeUrl,
  sha1Short,
  sanitizeSegment,
  getExt,
  isDownloadableExt,
  isAmbiguousExt,
  normalizeContentType,
  assetLocalPath,
  extractCssUrls
};
