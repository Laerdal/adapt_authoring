const assert = require('assert');
const fs = require('fs-extra');
const os = require('os');
const path = require('path');
const { createLoader, plain } = require('./pwa.loader');

describe('pwa analyzer', function () {
  const load = createLoader();
  const analyzer = load('analyzer');
  const { ReportBuilder, addAnalysis } = load('report');

  describe('scanners', function () {
    it('scanHtml finds remote assets, frames, scripts, links; ignores local and data: refs', function () {
      const html = `
        <img src="https://cdn.example.com/a.png" srcset="//cdn.example.com/b.png 1x, https://cdn.example.com/c.png 2x">
        <img src="local/d.png"><img src="data:image/png;base64,AAAA">
        <video poster="https://cdn.example.com/p.jpg"><source src="https://cdn.example.com/v.mp4"></video>
        <link rel="stylesheet" href="https://fonts.example.com/css?family=Roboto&amp;display=swap">
        <link rel="canonical" href="https://example.com/page">
        <iframe src="https://www.youtube.com/embed/abc"></iframe>
        <script src="https://www.googletagmanager.com/gtm.js"></script>
        <a href="https://example.com/doc.pdf">doc</a>
        <div style="background:url('https://cdn.example.com/bg.jpg')"></div>
        <style>.x{background:url(https://cdn.example.com/inline.png)}</style>
        <script>window.API_1484_11 = {};</script>`;
      const { refs, scriptTexts } = analyzer.scanHtml(html, { file: 'index.html' });
      const byUrl = Object.fromEntries(refs.map(r => [r.url, r.kind]));
      assert.strictEqual(byUrl['https://cdn.example.com/a.png'], 'img');
      assert.strictEqual(byUrl['https://cdn.example.com/b.png'], 'img');
      assert.strictEqual(byUrl['https://cdn.example.com/c.png'], 'img');
      assert.strictEqual(byUrl['https://cdn.example.com/p.jpg'], 'img');
      assert.strictEqual(byUrl['https://cdn.example.com/v.mp4'], 'media');
      assert.strictEqual(byUrl['https://fonts.example.com/css?family=Roboto&display=swap'], 'style');
      assert.strictEqual(byUrl['https://www.youtube.com/embed/abc'], 'frame');
      assert.strictEqual(byUrl['https://www.googletagmanager.com/gtm.js'], 'script');
      assert.strictEqual(byUrl['https://example.com/doc.pdf'], 'link');
      assert.strictEqual(byUrl['https://cdn.example.com/bg.jpg'], 'css-url');
      assert.strictEqual(byUrl['https://cdn.example.com/inline.png'], 'css-url');
      assert.strictEqual(byUrl['https://example.com/page'], undefined); // canonical is not a resource
      assert(!refs.some(r => r.url.includes('local/d.png') || r.url.startsWith('data:')));
      assert.strictEqual(scriptTexts.length, 1);
    });

    it('scanCss finds url() and @import, ignores comments and data URIs, resolves against a remote base', function () {
      const css = `@import url("https://fonts.example.com/a.css");
        @import 'https://fonts.example.com/b.css';
        /* url(https://commented.example.com/x.png) */
        @font-face{src:url(https://cdn.example.com/f.woff2) format('woff2'), url(data:font/woff;base64,AAA)}`;
      const refs = analyzer.scanCss(css, { file: 'adapt.css' });
      assert.deepStrictEqual(plain(refs.map(r => [r.url, r.kind])), [
        ['https://fonts.example.com/a.css', 'css-import'],
        ['https://fonts.example.com/b.css', 'css-import'],
        ['https://cdn.example.com/f.woff2', 'css-url']
      ]);
      const remote = analyzer.scanCss('a{background:url(../img/x.png)} @import "base.css";', {
        file: 'https://h.example.com/css/main.css', baseUrl: 'https://h.example.com/css/main.css'
      });
      assert.deepStrictEqual(plain(remote.map(r => r.url)), ['https://h.example.com/img/x.png', 'https://h.example.com/css/base.css']);
      // relative refs in LOCAL css are package files, not remote references
      assert.deepStrictEqual(plain(analyzer.scanCss('a{background:url(img/x.png)}', { file: 'adapt.css' })), []);
    });

    it('scanJsonValue finds whole-string URLs and HTML embedded in strings, with a readable location', function () {
      const data = [
        { _id: 'c-05', _component: 'text', body: '<p><img src="https://cdn.example.com/in-body.png"> <a href="https://example.com/x.pdf#page=2">x</a></p>' },
        { _id: 'c-06', _graphic: { src: 'https://cdn.example.com/g.jpg' }, plain: 'visit https://example.com in text' },
        { _id: 'c-07', _xapi: { endpoint: 'https://lrs.example.com/data/xAPI/' } }
      ];
      const refs = analyzer.scanJsonValue(data, { file: 'course/en/components.json' });
      const byUrl = Object.fromEntries(refs.map(r => [r.url, r]));
      assert.strictEqual(byUrl['https://cdn.example.com/in-body.png'].kind, 'img');
      assert.strictEqual(byUrl['https://cdn.example.com/in-body.png'].location, '[_id=c-05].body');
      assert.strictEqual(byUrl['https://example.com/x.pdf'].fragment, '#page=2');
      assert.strictEqual(byUrl['https://cdn.example.com/g.jpg'].kind, 'json-string');
      assert.strictEqual(byUrl['https://cdn.example.com/g.jpg'].location, '[_id=c-06]._graphic.src');
      assert(byUrl['https://lrs.example.com/data/xAPI/']);
      assert(!byUrl['https://example.com/']); // URL mentioned in prose is not a resource
    });

    it('scanJs is detect-only and only reports services/embeds', function () {
      const js = 'var a="https://www.youtube.com/iframe_api"; var b="https://cdn.example.com/lib.png"; var c=window.API_1484_11;';
      const r = analyzer.scanJs(js, { file: 'adapt/js/adapt.min.js' });
      assert.deepStrictEqual(plain(r.refs.map(x => x.url)), ['https://www.youtube.com/iframe_api']);
      assert.strictEqual(r.signals[0].service, 'scorm');
    });
  });

  describe('decide', function () {
    it('downloads assets and reports scripts, frames, embeds, services and plain links', function () {
      const d = (url, kind) => analyzer.decide({ url, kind });
      assert.strictEqual(d('https://c.example.com/a.png', 'img').action, 'download');
      assert.strictEqual(d('https://c.example.com/f', 'css-url').action, 'download');
      assert.strictEqual(d('https://c.example.com/doc.pdf', 'link').action, 'download');
      assert.strictEqual(d('https://c.example.com/a.css', 'json-string').isCss, true);
      assert.strictEqual(d('https://c.example.com/a.js', 'script').report.category, 'external-script');
      assert.strictEqual(d('https://c.example.com/page', 'frame').report.category, 'external-frame');
      assert.strictEqual(d('https://www.youtube.com/embed/a', 'frame').report.category, 'embed');
      assert.strictEqual(d('https://c.example.com/page', 'link').report.category, 'external-link');
      // bare JSON URLs with an unknown/missing extension are probed by Content-Type (e.g. Brandfolder ".auto")
      const brand = d('https://cdn.brandfolder.io/XKYFV0R3/at/abc/1Select_Sim_LLEAP.auto', 'json-string');
      assert.strictEqual(brand.action, 'download');
      assert.strictEqual(brand.probe, true);
      assert.strictEqual(d('https://c.example.com/page', 'json-string').action, 'download');
      // ...but obvious pages/scripts/archives and plain <a href> links are not
      assert.strictEqual(d('https://c.example.com/index.html', 'json-string').report.category, 'external-link');
      assert.strictEqual(d('https://c.example.com/x.auto', 'link').report.category, 'external-link');
    });
  });

  describe('analyzeBuild on a fixture build folder', function () {
    let root;

    beforeEach(async function () {
      root = fs.mkdtempSync(path.join(os.tmpdir(), 'pwa-analyzer-'));
      await fs.outputFile(path.join(root, 'index.html'), '<html><head><link rel="stylesheet" href="https://fonts.example.com/main.css"><link href="adapt.css" rel="stylesheet"></head><body><img src="https://cdn.example.com/hero.png"><script src="adapt/js/app.js"></script></body></html>');
      await fs.outputFile(path.join(root, 'adapt.css'), '.a{background:url(images/local.png)} .b{background:url(//cdn.example.com/b.png)}');
      await fs.outputJson(path.join(root, 'course', 'en', 'components.json'), [
        { _id: 'c-1', body: '<p><iframe src="https://player.vimeo.com/video/1"></iframe></p>' }
      ]);
      await fs.outputJson(path.join(root, 'course', 'config.json'), { _xapi: { endpoint: 'https://lrs.example.com/xapi/' } });
      await fs.outputFile(path.join(root, 'adapt', 'js', 'app.js'), 'var s = window.API_1484_11;');
      await fs.outputFile(path.join(root, 'offline-assets', 'ignored.html'), '<img src="https://skipped.example.com/x.png">');
    });

    afterEach(function () {
      fs.removeSync(root);
    });

    it('recurses into remote CSS to depth 2 and stops at depth 3', async function () {
      const sheets = {
        'https://fonts.example.com/main.css': { text: '@import url("https://fonts.example.com/level2.css"); .x{background:url(img/one.png)}', finalUrl: 'https://fonts.example.com/main.css' },
        'https://fonts.example.com/level2.css': { text: '@import "level3.css"; @font-face{src:url(../fonts/f.woff2)}', finalUrl: 'https://fonts.example.com/level2.css' }
      };
      const fetched = [];
      const analysis = await analyzer.analyzeBuild(root, {
        fetchCss: async (url) => {
          fetched.push(url);
          return sheets[url] ? Object.assign({ outcome: 'ok' }, sheets[url]) : { outcome: 'not_found', reason: 'HTTP 404' };
        }
      });
      assert.deepStrictEqual(plain(fetched.sort()), ['https://fonts.example.com/level2.css', 'https://fonts.example.com/main.css']);
      const urls = analysis.refs.filter(r => r.action === 'download').map(r => r.url);
      assert(urls.includes('https://fonts.example.com/img/one.png'));
      assert(urls.includes('https://fonts.example.com/fonts/f.woff2'));
      assert(urls.includes('https://cdn.example.com/hero.png'));
      assert(urls.includes('https://cdn.example.com/b.png'));
      const limited = analysis.refs.find(r => r.url === 'https://fonts.example.com/level3.css');
      assert.strictEqual(limited.action, 'report');
      assert.strictEqual(limited.report.category, 'css-depth-limit');
      assert(!analysis.refs.some(r => r.url.includes('skipped.example.com')), 'offline-assets is not scanned');
    });

    it('reports a runtime-service/embed picture and a well-formed report without downloading anything', async function () {
      const analysis = await analyzer.analyzeBuild(root);
      const builder = new ReportBuilder({ courseId: '0123456789abcdef01234567', now: () => new Date('2026-01-02T03:04:05Z') });
      addAnalysis(builder, analysis);
      const report = builder.build('analyzed');

      assert.deepStrictEqual(plain(Object.keys(report)), ['courseId', 'generatedAt', 'status', 'summary', 'downloaded', 'notAvailableOffline', 'runtimeServices', 'validation']);
      assert.strictEqual(report.generatedAt, '2026-01-02T03:04:05.000Z');
      assert.strictEqual(report.status, 'analyzed');
      assert.deepStrictEqual(plain(report.downloaded), []);
      assert.deepStrictEqual(plain(Object.keys(report.validation)), ['errors', 'warnings']);

      const names = report.runtimeServices.map(s => s.name).sort();
      assert.deepStrictEqual(plain(names), ['scorm', 'vimeo', 'xapi-lrs']);
      const vimeo = report.notAvailableOffline.find(n => n.url === 'https://player.vimeo.com/video/1');
      assert.strictEqual(vimeo.category, 'embed');
      assert.deepStrictEqual(plain(Object.keys(vimeo).sort()), ['category', 'foundIn', 'impact', 'reason', 'suggestion', 'url']);
      assert(vimeo.foundIn[0].startsWith('course/en/components.json'));
      const xapi = report.notAvailableOffline.find(n => n.url === 'https://lrs.example.com/xapi/');
      assert.strictEqual(xapi.category, 'runtime-service');
      assert(report.summary.downloadable >= 3);
    });
  });
});
