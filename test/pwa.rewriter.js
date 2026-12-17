const assert = require('assert');
const fs = require('fs-extra');
const os = require('os');
const path = require('path');
const { createLoader, plain } = require('./pwa.loader');

describe('pwa rewriter', function () {
  const load = createLoader();
  const rewriter = load('rewriter');
  const urlUtils = load('urlUtils');

  describe('path maths', function () {
    it('JSON resolves against the index.html root, HTML and CSS against the referencing file', function () {
      const asset = 'offline-assets/images/cdn.example.com/abc-a.png';
      assert.strictEqual(rewriter.rewritePath('json', 'course/en/components.json', asset), asset);
      assert.strictEqual(rewriter.rewritePath('html', 'index.html', asset), asset);
      assert.strictEqual(rewriter.rewritePath('html', 'pages/a/b.html', asset), '../../' + asset);
      assert.strictEqual(rewriter.rewritePath('css', 'adapt.css', asset), asset);
      assert.strictEqual(rewriter.rewritePath('css', 'adapt/css/theme.css', asset), '../../' + asset);
      assert.strictEqual(
        rewriter.rewritePath('css', 'offline-assets/styles/fonts.example.com/1-main.css', 'offline-assets/fonts/fonts.gstatic.com/2-f.woff2'),
        '../../fonts/fonts.gstatic.com/2-f.woff2');
    });
  });

  describe('assetLocalPath layout', function () {
    it('uses offline-assets/<type>/<host>/<sha1-10>-<name>.<ext>', function () {
      const p = urlUtils.assetLocalPath('https://Cdn.Example.com/some dir/My Photo.PNG?v=2', 'image/png');
      assert(/^offline-assets\/images\/cdn\.example\.com\/[0-9a-f]{10}-My_Photo\.png$/.test(p), p);
      assert(/^offline-assets\/fonts\/h\.example\.com\/[0-9a-f]{10}-font\.woff2$/.test(urlUtils.assetLocalPath('https://h.example.com/font', 'font/woff2')), 'ext from content-type');
      // unknown URL extension (Brandfolder ".auto"): extension and type come from the Content-Type
      const auto = urlUtils.assetLocalPath('https://cdn.brandfolder.io/XKYFV0R3/at/abc/1Select_Sim_LLEAP.auto', 'image/png');
      assert(/^offline-assets\/images\/cdn\.brandfolder\.io\/[0-9a-f]{10}-1Select_Sim_LLEAP\.png$/.test(auto), auto);
      assert(/\.jpg$/.test(urlUtils.assetLocalPath('https://h.example.com/x.auto', 'image/jpeg')));
      // nothing better known from the Content-Type: keep the URL's own extension under other/
      assert(/^offline-assets\/other\/h\.example\.com\/[0-9a-f]{10}-x\.auto$/.test(urlUtils.assetLocalPath('https://h.example.com/x.auto', 'application/octet-stream')));
      assert.notStrictEqual(urlUtils.assetLocalPath('https://h.example.com/a.png?x=1', ''), urlUtils.assetLocalPath('https://h.example.com/a.png?x=2', ''));
    });
  });

  describe('text rewriting', function () {
    const asset = 'offline-assets/images/cdn.example.com/abc-a.png';
    const map = new Map([['https://cdn.example.com/a.png', asset], ['https://cdn.example.com/q.png?v=1&w=2', 'offline-assets/images/cdn.example.com/q.png']]);

    it('rewrites absolute, protocol-relative and &amp; URLs, keeps #fragments, leaves unknown URLs and logs each rewrite', function () {
      const logs = [];
      const html = '<img src="https://cdn.example.com/a.png"> <img src="//cdn.example.com/a.png#frag"> ' +
        '<img src="https://cdn.example.com/q.png?v=1&amp;w=2"> <a href="https://example.com/keep">k</a>';
      const out = rewriter.rewriteTokens(html, { map, kind: 'html', fromFile: 'index.html', log: m => logs.push(m) });
      assert(out.includes(`<img src="${asset}">`));
      assert(out.includes(`<img src="${asset}#frag">`));
      assert(out.includes('src="offline-assets/images/cdn.example.com/q.png"'));
      assert(out.includes('href="https://example.com/keep"'));
      assert.strictEqual(logs.length, 3);
      assert(logs[0].includes('https://cdn.example.com/a.png') && logs[0].includes(asset));
    });

    it('rewrites CSS url() relative to the CSS file and resolves relative refs of remote CSS', function () {
      const cssMap = new Map([
        ['https://cdn.example.com/a.png', asset],
        ['https://h.example.com/fonts/f.woff2', 'offline-assets/fonts/h.example.com/1-f.woff2']
      ]);
      const local = rewriter.rewriteCssText('.a{background:url("https://cdn.example.com/a.png")} .b{background:url(images/x.png)}', { map: cssMap, fromFile: 'adapt/css/t.css' });
      assert.strictEqual(local, `.a{background:url("../../${asset}")} .b{background:url(images/x.png)}`);
      const remote = rewriter.rewriteCssText('@font-face{src:url(../fonts/f.woff2#iefix)}', {
        map: cssMap, fromFile: 'offline-assets/styles/h.example.com/9-main.css', baseUrl: 'https://h.example.com/css/main.css'
      });
      assert.strictEqual(remote, '@font-face{src:url(../../fonts/h.example.com/1-f.woff2#iefix)}');
    });
  });

  describe('rewritePackage', function () {
    let root;
    beforeEach(async function () {
      root = fs.mkdtempSync(path.join(os.tmpdir(), 'pwa-rewriter-'));
      await fs.outputFile(path.join(root, 'index.html'), '<img src="https://cdn.example.com/a.png"><script>var u="https://cdn.example.com/a.png";</script>');
      await fs.outputFile(path.join(root, 'adapt', 'css', 't.css'), '.a{background:url(https://cdn.example.com/a.png)}');
      await fs.outputJson(path.join(root, 'course', 'en', 'c.json'), [{ body: '<p><img src="https://cdn.example.com/a.png#x"></p>', src: 'https://cdn.example.com/a.png', keep: 'https://example.com/z' }], { spaces: 2 });
      await fs.outputFile(path.join(root, 'adapt', 'js', 'app.js'), 'var u="https://cdn.example.com/a.png";');
      await fs.outputFile(path.join(root, 'offline-assets', 'styles', 'h.example.com', '1-m.css'), '.x{background:url(img/p.png)}');
    });
    afterEach(function () { fs.removeSync(root); });

    it('rewrites html/css/json (and downloaded css), never JavaScript', async function () {
      const asset = 'offline-assets/images/cdn.example.com/abc-a.png';
      const map = new Map([
        ['https://cdn.example.com/a.png', asset],
        ['https://h.example.com/css/img/p.png', 'offline-assets/images/h.example.com/2-p.png']
      ]);
      const logs = [];
      const res = await rewriter.rewritePackage(root, {
        map,
        downloadedCss: [{ localPath: 'offline-assets/styles/h.example.com/1-m.css', finalUrl: 'https://h.example.com/css/m.css' }],
        log: m => logs.push(m)
      });
      assert.strictEqual(res.filesRewritten, 4);
      assert.strictEqual(res.rewrites.length, logs.length);
      const indexHtml = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
      assert(indexHtml.startsWith(`<img src="${asset}">`));
      assert(indexHtml.includes('<script>var u="https://cdn.example.com/a.png";</script>'), 'inline JS untouched');
      assert(fs.readFileSync(path.join(root, 'adapt/css/t.css'), 'utf8').includes(`url(../../${asset})`));
      const json = fs.readJsonSync(path.join(root, 'course/en/c.json'));
      assert.strictEqual(json[0].src, asset);
      assert(json[0].body.includes(`src="${asset}#x"`));
      assert.strictEqual(json[0].keep, 'https://example.com/z');
      assert.strictEqual(fs.readFileSync(path.join(root, 'adapt/js/app.js'), 'utf8'), 'var u="https://cdn.example.com/a.png";');
      assert(fs.readFileSync(path.join(root, 'offline-assets/styles/h.example.com/1-m.css'), 'utf8').includes('url(../../images/h.example.com/2-p.png)'));
      assert(plain(res.rewrites).every(r => r.file && r.from && r.to));
    });
  });
});
