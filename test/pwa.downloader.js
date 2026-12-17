const assert = require('assert');
const fs = require('fs-extra');
const http = require('http');
const os = require('os');
const path = require('path');
const { createLoader, plain } = require('./pwa.loader');

describe('pwa downloader', function () {
  const downloader = createLoader()('downloader');
  let server;
  let base;
  let host;
  let hits;
  let seenHeaders;
  let tmp;

  before(function (done) {
    server = http.createServer((req, res) => {
      hits[req.url] = (hits[req.url] || 0) + 1;
      seenHeaders.push(req.headers);
      const u = req.url;
      if (u === '/ok.png') { res.writeHead(200, { 'Content-Type': 'image/png' }); return res.end(Buffer.from('PNGDATA')); }
      if (u === '/noext') { res.writeHead(200, { 'Content-Type': 'font/woff2' }); return res.end('FONT'); }
      if (u === '/forbidden') { res.writeHead(403); return res.end('no'); }
      if (u === '/unauthorized') { res.writeHead(401); return res.end('no'); }
      if (u === '/missing') { res.writeHead(404); return res.end('no'); }
      if (u === '/boom') { res.writeHead(500); return res.end('no'); }
      if (u === '/redirect') { res.writeHead(302, { Location: '/ok.png' }); return res.end(); }
      if (u === '/loop') { res.writeHead(302, { Location: '/loop' }); return res.end(); }
      if (u.startsWith('/chain/')) {
        const n = parseInt(u.split('/')[2], 10);
        if (n === 0) { res.writeHead(200, { 'Content-Type': 'image/png' }); return res.end('X'); }
        res.writeHead(302, { Location: `/chain/${n - 1}` });
        return res.end();
      }
      if (u === '/to-metadata') { res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' }); return res.end(); }
      if (u === '/to-ipv6') { res.writeHead(302, { Location: 'http://[::1]/' }); return res.end(); }
      if (u === '/to-file') { res.writeHead(302, { Location: 'file:///etc/passwd' }); return res.end(); }
      if (u === '/to-private') { res.writeHead(302, { Location: 'http://10.1.2.3/x.png' }); return res.end(); }
      if (u === '/big-declared') { res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': '100000' }); return res.end(Buffer.alloc(100000)); }
      if (u === '/big-streamed') {
        res.writeHead(200, { 'Content-Type': 'image/png' });
        res.write(Buffer.alloc(600));
        return setTimeout(() => res.end(Buffer.alloc(600)), 20);
      }
      if (u === '/html') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end('<html>login</html>'); }
      if (u === '/hang') return; // never responds
      if (u === '/slow-body') { res.writeHead(200, { 'Content-Type': 'image/png' }); res.write('a'); return; }
      if (u === '/a.css') { res.writeHead(200, { 'Content-Type': 'text/css' }); return res.end('a{}'); }
      res.writeHead(404); res.end();
    });
    server.listen(0, '127.0.0.1', () => {
      host = `127.0.0.1:${server.address().port}`;
      base = `http://${host}`;
      done();
    });
  });

  after(function (done) { server.close(done); });

  beforeEach(function () {
    hits = {};
    seenHeaders = [];
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pwa-downloader-'));
  });

  afterEach(function () { fs.removeSync(tmp); });

  const opts = (extra) => Object.assign({ trustedHosts: [host], timeoutMs: 1000 }, extra);

  describe('outcomes', function () {
    it('ok: 200 returns the body and content type', async function () {
      const r = await downloader.fetchResource(`${base}/ok.png`, opts());
      assert.strictEqual(r.outcome, 'ok');
      assert.strictEqual(r.contentType, 'image/png');
      assert.strictEqual(r.buffer.toString(), 'PNGDATA');
    });

    it('auth_required for 401 and 403, not_found for 404, error for 500', async function () {
      assert.strictEqual((await downloader.fetchResource(`${base}/forbidden`, opts())).outcome, 'auth_required');
      assert.strictEqual((await downloader.fetchResource(`${base}/unauthorized`, opts())).outcome, 'auth_required');
      assert.strictEqual((await downloader.fetchResource(`${base}/missing`, opts())).outcome, 'not_found');
      const err = await downloader.fetchResource(`${base}/boom`, opts());
      assert.strictEqual(err.outcome, 'error');
      assert.strictEqual(err.status, 500);
    });

    it('follows a redirect and reports the final URL', async function () {
      const r = await downloader.fetchResource(`${base}/redirect`, opts());
      assert.strictEqual(r.outcome, 'ok');
      assert.strictEqual(r.finalUrl, `${base}/ok.png`);
    });

    it('allows exactly 5 redirects and fails on the 6th', async function () {
      assert.strictEqual((await downloader.fetchResource(`${base}/chain/5`, opts())).outcome, 'ok');
      const r = await downloader.fetchResource(`${base}/chain/6`, opts());
      assert.strictEqual(r.outcome, 'error');
      assert(/redirect/i.test(r.reason));
      assert.strictEqual((await downloader.fetchResource(`${base}/loop`, opts())).outcome, 'error');
    });

    it('too_large when Content-Length exceeds the limit and when a streamed body does', async function () {
      const declared = await downloader.fetchResource(`${base}/big-declared`, opts({ maxBytes: 1000 }));
      assert.strictEqual(declared.outcome, 'too_large');
      const streamed = await downloader.fetchResource(`${base}/big-streamed`, opts({ maxBytes: 1000 }));
      assert.strictEqual(streamed.outcome, 'too_large');
    });

    it('timeout when the server never answers and when the body stalls', async function () {
      assert.strictEqual((await downloader.fetchResource(`${base}/hang`, opts({ timeoutMs: 150 }))).outcome, 'timeout');
      assert.strictEqual((await downloader.fetchResource(`${base}/slow-body`, opts({ timeoutMs: 150 }))).outcome, 'timeout');
    });

    it('blocked_type for an HTML response (e.g. a login page served with 200)', async function () {
      const r = await downloader.fetchResource(`${base}/html`, opts());
      assert.strictEqual(r.outcome, 'blocked_type');
    });

    it('does not send credentials or cookies', async function () {
      await downloader.fetchResource(`${base}/redirect`, opts());
      assert(seenHeaders.length >= 2);
      seenHeaders.forEach(h => {
        assert.strictEqual(h.authorization, undefined);
        assert.strictEqual(h.cookie, undefined);
        assert.strictEqual(h.referer, undefined);
      });
    });

    it('streams to disk through dest() and leaves no .part file behind', async function () {
      const file = path.join(tmp, 'sub', 'ok.png');
      const r = await downloader.fetchResource(`${base}/ok.png`, opts({ dest: () => file }));
      assert.strictEqual(r.outcome, 'ok');
      assert.strictEqual(fs.readFileSync(file, 'utf8'), 'PNGDATA');
      assert.deepStrictEqual(plain(fs.readdirSync(path.join(tmp, 'sub'))), ['ok.png']);
      const big = await downloader.fetchResource(`${base}/big-streamed`, opts({ maxBytes: 1000, dest: () => path.join(tmp, 'big.png') }));
      assert.strictEqual(big.outcome, 'too_large');
      assert.strictEqual(fs.existsSync(path.join(tmp, 'big.png')), false);
      assert.strictEqual(fs.existsSync(path.join(tmp, 'big.png.part')), false);
    });
  });

  describe('SSRF guard', function () {
    it('rejects non-http(s) protocols and URLs with credentials', async function () {
      for (const url of ['file:///etc/passwd', 'ftp://example.com/a.png', 'gopher://example.com/', 'http://user:pw@example.com/a.png']) {
        const r = await downloader.fetchResource(url, { timeoutMs: 500 });
        assert.strictEqual(r.outcome, 'ssrf_blocked', url);
      }
    });

    it('rejects loopback, RFC1918, link-local and IPv6 literal addresses', async function () {
      const blocked = [
        'http://127.0.0.1/a.png', 'http://127.1.2.3/a.png', 'http://10.0.0.1/a.png', 'http://172.16.5.5/a.png',
        'http://172.31.255.255/a.png', 'http://192.168.0.10/a.png', 'http://169.254.169.254/latest/meta-data/',
        'http://0.0.0.0/a.png', 'http://[::1]/a.png', 'http://[fc00::1]/a.png', 'http://[fd12:3456::1]/a.png',
        'http://[fe80::1]/a.png', 'http://[::ffff:127.0.0.1]/a.png', 'http://[::ffff:10.0.0.1]/a.png',
        'http://2130706433/a.png', 'http://0x7f.0.0.1/a.png'
      ];
      for (const url of blocked) {
        const r = await downloader.fetchResource(url, { timeoutMs: 500 });
        assert.strictEqual(r.outcome, 'ssrf_blocked', url + ' -> ' + r.outcome + ' ' + r.reason);
      }
    });

    it('isBlockedAddress covers the documented ranges and allows public addresses', function () {
      const b = downloader.isBlockedAddress;
      ['127.0.0.1', '10.255.255.255', '172.16.0.1', '172.31.0.1', '192.168.1.1', '169.254.1.1', '100.64.0.1', '0.0.0.0',
        '::1', '::', 'fc00::1', 'fdff::1', 'fe80::abcd', '::ffff:7f00:1', '::ffff:192.168.0.1', '64:ff9b::7f00:1']
        .forEach(ip => assert.strictEqual(b(ip), true, ip));
      ['8.8.8.8', '172.15.0.1', '172.32.0.1', '1.1.1.1', '2606:4700:4700::1111', '::ffff:8.8.8.8']
        .forEach(ip => assert.strictEqual(b(ip), false, ip));
    });

    it('resolves DNS and rejects hostnames that point at private addresses', async function () {
      const priv = async () => [{ address: '10.0.0.5', family: 4 }];
      const mixed = async () => [{ address: '93.184.216.34', family: 4 }, { address: '127.0.0.1', family: 4 }];
      const pub = async () => [{ address: '93.184.216.34', family: 4 }];
      await assert.rejects(() => downloader.assertUrlAllowed('http://evil.example.com/a.png', { lookup: priv }), /blocked address/);
      await assert.rejects(() => downloader.assertUrlAllowed('http://rebind.example.com/a.png', { lookup: mixed }), /blocked address/);
      await downloader.assertUrlAllowed('https://cdn.example.com/a.png', { lookup: pub });
    });

    it('blocks a real hostname that resolves to loopback (localhost) via the connect-time guard', async function () {
      const r = await downloader.fetchResource(`http://localhost:${server.address().port}/ok.png`, { timeoutMs: 1000 });
      assert.strictEqual(r.outcome, 'ssrf_blocked', r.reason);
      assert.strictEqual(hits['/ok.png'], undefined, 'no request reached the server');
    });

    it('re-checks every redirect hop (metadata IP, IPv6 loopback, file:, RFC1918)', async function () {
      for (const p of ['/to-metadata', '/to-ipv6', '/to-file', '/to-private']) {
        const r = await downloader.fetchResource(`${base}${p}`, opts());
        assert.strictEqual(r.outcome, 'ssrf_blocked', p + ' -> ' + r.outcome + ' ' + r.reason);
      }
    });
  });

  describe('createDownloader', function () {
    it('dedupes by normalised URL (fragment, host case, default port) and writes the documented layout', async function () {
      const d = downloader.createDownloader(opts({ root: tmp }));
      const items = [
        { url: `${base}/ok.png` },
        { url: `${base}/ok.png#fragment` },
        { url: `HTTP://${host.toUpperCase()}/ok.png` },
        { url: `${base}/noext` }
      ];
      const progress = [];
      const results = await d.downloadAll(items, (done, total) => progress.push([done, total]));
      assert.strictEqual(hits['/ok.png'], 1);
      assert.strictEqual(results.size, 2);
      const entry = results.get(`${base}/ok.png`);
      assert.strictEqual(entry.outcome, 'ok');
      assert(/^offline-assets\/images\/127\.0\.0\.1_\d+\/[0-9a-f]{10}-ok\.png$/.test(entry.localPath), entry.localPath);
      assert.strictEqual(fs.readFileSync(path.join(tmp, entry.localPath), 'utf8'), 'PNGDATA');
      const font = results.get(`${base}/noext`);
      assert(/^offline-assets\/fonts\/127\.0\.0\.1_\d+\/[0-9a-f]{10}-noext\.woff2$/.test(font.localPath), font.localPath);
      assert.deepStrictEqual(plain(progress[progress.length - 1]), [2, 2]);
    });

    it('caches CSS fetched for analysis so it is not downloaded twice, and keeps failures as outcomes', async function () {
      const d = downloader.createDownloader(opts({ root: tmp }));
      const css = await d.fetchCss(`${base}/a.css`);
      assert.strictEqual(css.outcome, 'ok');
      assert.strictEqual(css.text, 'a{}');
      const all = await d.downloadAll([{ url: `${base}/a.css`, isCss: true }, { url: `${base}/missing` }, { url: `${base}/forbidden` }]);
      assert.strictEqual(hits['/a.css'], 1);
      assert.strictEqual(all.get(`${base}/missing`).outcome, 'not_found');
      assert.strictEqual(all.get(`${base}/forbidden`).outcome, 'auth_required');
      assert(fs.existsSync(path.join(tmp, all.get(`${base}/a.css`).localPath)));
    });

    it('dry run (no root) writes nothing', async function () {
      const d = downloader.createDownloader(opts());
      const r = await d.download(`${base}/ok.png`);
      assert.strictEqual(r.outcome, 'ok');
      assert.deepStrictEqual(plain(fs.readdirSync(tmp)), []);
    });
  });
});
