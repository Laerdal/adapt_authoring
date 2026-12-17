const assert = require('assert');
const AdmZip = require('adm-zip');
const crypto = require('crypto');
const fs = require('fs-extra');
const http = require('http');
const os = require('os');
const path = require('path');
const { createLoader, plain } = require('./pwa.loader');

const COURSE_ID = '0123456789abcdef01234567';

function hashTree(dir) {
  const out = {};
  (function walk(d) {
    fs.readdirSync(d, { withFileTypes: true }).forEach(e => {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out[path.relative(dir, p)] = crypto.createHash('sha1').update(fs.readFileSync(p)).digest('hex');
    });
  })(dir);
  return out;
}

describe('pwa job runner (end to end on a fixture build folder)', function () {
  let server;
  let host;
  let base;
  let hits;
  let workDir;
  let buildFolder;
  let jobsRoot;
  let publishCalls;
  let deps;
  let jobRunner;
  let createDownloader;

  before(function (done) {
    server = http.createServer((req, res) => {
      hits[req.url] = (hits[req.url] || 0) + 1;
      const png = (body) => { res.writeHead(200, { 'Content-Type': 'image/png' }); res.end(body); };
      switch (req.url) {
        case '/hero.png': return png('HERO');
        case '/body.png': return png('BODY');
        case '/bg.png': return png('BG');
        case '/font.woff2': res.writeHead(200, { 'Content-Type': 'font/woff2' }); return res.end('FONT');
        case '/doc.pdf': res.writeHead(200, { 'Content-Type': 'application/pdf' }); return res.end('%PDF');
        case '/css/main.css':
          res.writeHead(200, { 'Content-Type': 'text/css' });
          return res.end('@import url("imported.css");@font-face{font-family:F;src:url(../font.woff2#iefix)} .h{background:url("../bg.png")}');
        case '/css/imported.css': res.writeHead(200, { 'Content-Type': 'text/css' }); return res.end('.i{color:red}');
        case '/private.png': res.writeHead(403); return res.end();
        case '/gone.png': res.writeHead(404); return res.end();
        default: res.writeHead(404); return res.end();
      }
    });
    server.listen(0, '127.0.0.1', () => {
      host = `127.0.0.1:${server.address().port}`;
      base = `http://${host}`;
      done();
    });
  });

  after(function (done) { server.close(done); });

  beforeEach(async function () {
    hits = {};
    publishCalls = [];
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pwa-e2e-'));
    buildFolder = path.join(workDir, 'build');
    jobsRoot = path.join(workDir, 'pwa', COURSE_ID);
    await fs.outputFile(path.join(buildFolder, 'index.html'),
      `<html><head><link rel="stylesheet" href="${base}/css/main.css"><link rel="stylesheet" href="adapt.css"></head>` +
      `<body><img src="${base}/hero.png"><script src="adapt/js/app.js"></script></body></html>`);
    await fs.outputFile(path.join(buildFolder, 'adapt.css'), `.b{background:url(${base}/bg.png)}`);
    await fs.outputJson(path.join(buildFolder, 'course', 'en', 'components.json'), [
      { _id: 'c-1', body: `<p><img src="${base}/body.png"> <a href="${base}/doc.pdf#page=3">pdf</a> <iframe src="https://www.youtube.com/embed/abc"></iframe></p>` },
      { _id: 'c-2', _graphic: { src: `${base}/private.png`, alt: `${base}/gone.png` } }
    ], { spaces: 2 });
    await fs.outputJson(path.join(buildFolder, 'course', 'config.json'), { _xapi: { endpoint: 'https://lrs.example.com/data/xAPI/' } });
    await fs.outputFile(path.join(buildFolder, 'adapt', 'js', 'app.js'), `var s=window.API_1484_11; var u="${base}/hero.png";`);

    const loader = createLoader();
    createDownloader = loader('downloader').createDownloader;
    jobRunner = loader('jobRunner');
    deps = {
      getBuildFolder: () => buildFolder,
      getJobsRoot: () => jobsRoot,
      publish: async (id) => { publishCalls.push(id); },
      createDownloader: (o) => createDownloader(Object.assign({ trustedHosts: [host], timeoutMs: 1500 }, o))
    };
  });

  afterEach(function () { fs.removeSync(workDir); });

  it('analyze mode is a dry run: publishes, reports, downloads no assets, writes nothing and leaves BUILD_FOLDER untouched', async function () {
    const before = hashTree(buildFolder);
    const out = await jobRunner.runJob({ courseId: COURSE_ID, tenantId: 't1', mode: 'analyze', deps });
    assert.deepStrictEqual(plain(publishCalls), [COURSE_ID]);
    assert.strictEqual(out.status, 'analyzed');
    const r = out.report;
    assert.strictEqual(r.courseId, COURSE_ID);
    assert.strictEqual(r.status, 'analyzed');
    assert.deepStrictEqual(plain(r.downloaded), []);
    assert.deepStrictEqual(plain(r.runtimeServices.map(s => s.name).sort()), ['scorm', 'xapi-lrs', 'youtube']);
    assert(r.summary.downloadable >= 7);
    assert.strictEqual(hits['/hero.png'], undefined, 'assets are not downloaded in a dry run');
    assert.strictEqual(hits['/css/main.css'], 1, 'remote CSS is fetched to analyse depth');
    assert.deepStrictEqual(hashTree(buildFolder), before);
    assert.strictEqual(fs.existsSync(jobsRoot) ? fs.readdirSync(jobsRoot).length : 0, 0, 'staging removed');
    assert.strictEqual(jobRunner.locks.size, 0);
  });

  it('export downloads, rewrites, validates and zips with pwa-report.json - BUILD_FOLDER is never mutated', async function () {
    const before = hashTree(buildFolder);
    const events = [];
    const out = await jobRunner.runJob({ courseId: COURSE_ID, tenantId: 't1', mode: 'export', deps, progress: e => events.push(e) });

    assert.deepStrictEqual(hashTree(buildFolder), before, 'BUILD_FOLDER untouched');
    assert.strictEqual(out.status, 'completed_with_warnings');
    assert.deepStrictEqual(plain(out.report.validation.errors), []);
    assert(fs.existsSync(out.zipFile));
    assert(events.some(e => e.step === 'download') && events.some(e => e.step === 'zip'));
    assert(events.some(e => e.step === 'rewrite' && /^rewrite /.test(e.message)), 'each rewrite is logged');

    const zip = new AdmZip(out.zipFile);
    const names = zip.getEntries().map(e => e.entryName);
    assert(names.includes('pwa-report.json'));
    assert(names.includes('index.html') && names.includes('adapt.css'));
    const read = n => zip.readAsText(n);

    const report = JSON.parse(read('pwa-report.json'));
    assert.strictEqual(report.status, 'completed_with_warnings');
    assert.strictEqual(report.courseId, COURSE_ID);

    // layout + downloads
    const downloadedUrls = report.downloaded.map(d => d.url).sort();
    assert.deepStrictEqual(downloadedUrls, [
      `${base}/bg.png`, `${base}/body.png`, `${base}/css/imported.css`, `${base}/css/main.css`,
      `${base}/doc.pdf`, `${base}/font.woff2`, `${base}/hero.png`
    ].sort());
    report.downloaded.forEach(d => {
      assert(/^offline-assets\/(images|fonts|styles|documents)\/127\.0\.0\.1_\d+\/[0-9a-f]{10}-[^/]+$/.test(d.localPath), d.localPath);
      assert(names.includes(d.localPath), d.localPath + ' is in the zip');
    });
    const local = u => report.downloaded.find(d => d.url === u).localPath;

    assert.strictEqual(read(local(base + '/hero.png')), 'HERO', 'downloaded bytes round-trip through the zip');
    assert.strictEqual(read(local(base + '/font.woff2')), 'FONT');

    // index.html: relative to the HTML file (root); inline JS bundle untouched
    const index = read('index.html');
    assert(index.includes(`<img src="${local(base + '/hero.png')}">`));
    assert(index.includes(`href="${local(base + '/css/main.css')}"`));
    assert(!index.includes(base));
    // local css: root relative
    assert(read('adapt.css').includes(`url(${local(base + '/bg.png')})`));
    // JSON: index.html-root relative, fragment kept, unreachable/embed/service URLs untouched
    const components = JSON.parse(read('course/en/components.json'));
    assert(components[0].body.includes(`src="${local(base + '/body.png')}"`));
    assert(components[0].body.includes(`href="${local(base + '/doc.pdf')}#page=3"`));
    assert(components[0].body.includes('https://www.youtube.com/embed/abc'));
    assert.strictEqual(components[1]._graphic.src, `${base}/private.png`);
    assert.strictEqual(components[1]._graphic.alt, `${base}/gone.png`);
    // M3: tracking is disabled on the staged copy only
    const cfg = JSON.parse(read('course/config.json'));
    assert.strictEqual(cfg._xapi._isEnabled, false);
    assert.strictEqual(cfg._xapi.endpoint, '');
    assert.strictEqual(fs.readJsonSync(path.join(buildFolder, 'course', 'config.json'))._xapi.endpoint, 'https://lrs.example.com/data/xAPI/', 'BUILD_FOLDER config untouched');
    ['sw.js', 'manifest.webmanifest', 'offline-progress.js', 'icons/icon-192x192.png', 'icons/icon-512x512.png', 'pwa-report.html', 'README-offline.txt']
      .forEach(n => assert(names.includes(n), n + ' is in the zip'));
    assert(index.includes('rel="manifest"') && index.includes("register('sw.js'"));
    assert(/HTTPS/.test(read('README-offline.txt')) && /file:\/\//.test(read('README-offline.txt')));
    assert(read('pwa-report.html').includes('Not available offline'));
    const sw = read('sw.js');
    assert(sw.includes(JSON.stringify(encodeURI(local(base + '/hero.png')))), 'rewritten asset is precached');
    assert(!sw.includes('"sw.js"') && !sw.includes('pwa-report'), 'sw.js and report files are not precached');
    assert.strictEqual(report.runtimeServices.find(s => s.name === 'xapi-lrs').status, 'disabled for offline');
    // downloaded CSS: relative to the CSS file, relative refs resolved against the CSS URL
    const mainCss = read(local(base + '/css/main.css'));
    assert(mainCss.includes('url("imported.css")') === false);
    assert(mainCss.includes(`url(../../fonts/127.0.0.1_${host.split(':')[1]}/${path.posix.basename(local(base + '/font.woff2'))}#iefix)`), mainCss);
    assert(mainCss.includes(`url("../../images/127.0.0.1_${host.split(':')[1]}/${path.posix.basename(local(base + '/bg.png'))}")`), mainCss);
    assert(mainCss.includes(`url("${path.posix.basename(local(base + '/css/imported.css'))}")`), mainCss);
    // JS never rewritten
    assert.strictEqual(read('adapt/js/app.js'), `var s=window.API_1484_11; var u="${base}/hero.png";`);

    // report content
    const byCat = Object.fromEntries(report.notAvailableOffline.map(n => [n.url, n.category]));
    assert.strictEqual(byCat[`${base}/private.png`], 'auth_required');
    assert.strictEqual(byCat[`${base}/gone.png`], 'not_found');
    assert.strictEqual(byCat['https://www.youtube.com/embed/abc'], 'embed');
    assert.strictEqual(byCat['https://lrs.example.com/data/xAPI/'], 'runtime-service');
    assert.deepStrictEqual(plain(report.runtimeServices.map(s => s.name).sort()), ['offline-progress', 'scorm', 'xapi-lrs', 'youtube']);
    assert.strictEqual(report.summary.downloaded, 7);
    assert.strictEqual(report.summary.errors, 0);
    assert(report.summary.rewrites >= 8);

    // dedupe: each remote URL is downloaded once
    assert.strictEqual(hits['/hero.png'], 1);
    assert.strictEqual(hits['/css/main.css'], 1, 'CSS fetched for analysis is reused');
    assert.strictEqual(jobRunner.locks.size, 0);
    assert.deepStrictEqual(plain(fs.readdirSync(path.dirname(out.zipFile))), [`pwa-${COURSE_ID}.zip`], 'only the zip is kept');
    assert.strictEqual(jobRunner.getJobZip(COURSE_ID, out.jobId, deps), out.zipFile);
  });

  it('holds a per-course lock and releases it afterwards', async function () {
    let release;
    const gate = new Promise(r => { release = r; });
    const slow = Object.assign({}, deps, { publish: async () => { await gate; } });
    const first = jobRunner.runJob({ courseId: COURSE_ID, tenantId: 't1', mode: 'analyze', deps: slow });
    await assert.rejects(() => jobRunner.runJob({ courseId: COURSE_ID, tenantId: 't1', mode: 'analyze', deps }), err => err.code === 'PWA_LOCKED');
    release();
    await first;
    assert.strictEqual(jobRunner.locks.size, 0);
    await jobRunner.runJob({ courseId: COURSE_ID, tenantId: 't1', mode: 'analyze', deps });
  });

  it('releases the lock and cleans staging when the build is missing', async function () {
    await fs.remove(buildFolder);
    await assert.rejects(() => jobRunner.runJob({ courseId: COURSE_ID, tenantId: 't1', mode: 'export', deps }), err => err.code === 'PWA_NO_BUILD');
    assert.strictEqual(jobRunner.locks.size, 0);
    assert.strictEqual(fs.existsSync(jobsRoot) ? fs.readdirSync(jobsRoot).length : 0, 0);
  });

  it('rejects invalid course ids and refuses to resolve job zips for unsafe ids', async function () {
    await assert.rejects(() => jobRunner.runJob({ courseId: '../etc', tenantId: 't1', mode: 'analyze', deps }), err => err.code === 'PWA_BAD_COURSE');
    assert.strictEqual(jobRunner.getJobZip(COURSE_ID, '../../secret', deps), null);
    assert.strictEqual(jobRunner.getJobZip('../x', '00000000-0000-0000-0000-000000000000', deps), null);
  });

  it('validatePackage reports missing downloaded files and invalid JSON as errors', async function () {
    const builderMod = createLoader()('report');
    const builder = new builderMod.ReportBuilder({ courseId: COURSE_ID });
    const root = path.join(workDir, 'pkg');
    await fs.outputFile(path.join(root, 'index.html'), '<html></html>');
    await fs.outputFile(path.join(root, 'course', 'en', 'bad.json'), '{ not json');
    await jobRunner.validatePackage(root, { map: new Map([['https://x.example.com/a.png', 'offline-assets/images/x/aa-a.png']]), builder });
    const msgs = builder.errors.join('\n');
    assert(/missing from package/.test(msgs));
    assert(/Invalid JSON/.test(msgs));
  });
});
