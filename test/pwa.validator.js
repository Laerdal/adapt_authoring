const assert = require('assert');
const AdmZip = require('adm-zip');
const fs = require('fs-extra');
const os = require('os');
const path = require('path');
const { createLoader, plain } = require('./pwa.loader');

const COURSE_ID = '0123456789abcdef01234567';

describe('pwa validator (gate before zipping)', function () {
  this.timeout(10000);
  const load = createLoader();
  const packager = load('pwaPackager');
  const validator = load('validator');
  let root;

  async function makePackage(extra) {
    await fs.outputFile(path.join(root, 'index.html'), '<html><head></head><body><img src="assets/a.png"></body></html>');
    await fs.outputFile(path.join(root, 'assets', 'a.png'), 'PNG');
    await fs.outputJson(path.join(root, 'course', 'config.json'), { _defaultLanguage: 'en' });
    await fs.outputJson(path.join(root, 'course', 'en', 'course.json'), { title: 'Course' });
    await fs.outputJson(path.join(root, 'course', 'en', 'components.json'), [
      { _id: 'c1', _graphic: { src: 'assets/a.png' }, body: '<p><img src="assets/a.png?v=1"></p>' }
    ]);
    if (extra) await extra();
    await packager.packagePwa(root, { courseId: 'x', version: 'v1' });
  }
  const run = opts => validator.validatePwaPackage(root, opts).then(plain);

  beforeEach(function () { root = fs.mkdtempSync(path.join(os.tmpdir(), 'pwa-validator-')); });
  afterEach(function () { fs.removeSync(root); });

  it('accepts a well formed package', async function () {
    await makePackage();
    const r = await run();
    assert.deepStrictEqual(r.errors, []);
    assert.deepStrictEqual(r.warnings, []);
  });

  it('errors on precache entries that do not exist and on package files that are not precached', async function () {
    await makePackage();
    await fs.remove(path.join(root, 'assets', 'a.png'));
    await fs.outputFile(path.join(root, 'late.txt'), 'x');
    const msgs = (await run()).errors.join('\n');
    assert(/Precache entry does not exist in the package: assets\/a\.png/.test(msgs));
    assert(/Package file is not precached: late\.txt/.test(msgs));
  });

  it('errors on leftover remote refs in html/css/json unless they are reported', async function () {
    await makePackage();
    await fs.appendFile(path.join(root, 'index.html'), '<img src="https://cdn.example.com/leftover.png">');
    await fs.outputFile(path.join(root, 'offline-assets', 'styles', 'h', 'x.css'), '.a{background:url(https://cdn.example.com/css-left.png)}');
    await packager.packagePwa(root, { courseId: 'x', version: 'v2' }); // refresh precache
    let r = await run();
    assert(r.errors.some(e => /leftover\.png/.test(e)));
    assert(r.errors.some(e => /css-left\.png/.test(e)));
    r = await run({ allowedUrls: ['https://cdn.example.com/leftover.png', 'https://cdn.example.com/css-left.png'] });
    assert.deepStrictEqual(r.errors, []);
  });

  it('errors when the manifest is invalid, lacks required fields or points at missing/invalid icons', async function () {
    await makePackage();
    const file = path.join(root, 'manifest.webmanifest');
    const good = fs.readJsonSync(file);
    await fs.writeJson(file, Object.assign({}, good, { name: '', icons: [{ src: 'icons/nope.png', sizes: '1x1', type: 'image/png' }] }));
    let msgs = (await run()).errors.join('\n');
    assert(/missing required field "name"/.test(msgs));
    assert(/icon does not exist: icons\/nope\.png/.test(msgs));
    await fs.writeJson(file, good);
    await fs.writeFile(path.join(root, 'icons', 'icon-192x192.png'), 'not a png');
    assert((await run()).errors.some(e => /not a valid PNG: icons\/icon-192x192.png/.test(e)));
    await fs.writeFile(file, '{ nope');
    assert((await run()).errors.some(e => /manifest\.webmanifest is missing or not valid JSON/.test(e)));
  });

  it('errors on a sw.js syntax error and when index.html lacks the manifest link or registration', async function () {
    await makePackage();
    const sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
    await fs.writeFile(path.join(root, 'sw.js'), sw + '\nfunction (');
    assert((await run()).errors.some(e => /sw\.js has a syntax error/.test(e)));
    await fs.writeFile(path.join(root, 'sw.js'), sw);
    await fs.writeFile(path.join(root, 'index.html'), '<html><head></head><body></body></html>');
    const msgs = (await run()).errors.join('\n');
    assert(/does not reference manifest\.webmanifest/.test(msgs));
    assert(/does not register sw\.js/.test(msgs));
  });

  it('errors when an asset referenced from course JSON (plain or inside HTML) is missing, and rejects traversal', async function () {
    await makePackage();
    await fs.outputJson(path.join(root, 'course', 'en', 'blocks.json'), [
      { _id: 'b1', src: 'assets/missing.png', body: '<p><img src="assets/also-missing.jpg?x=1"><a href="https://example.com/x">ok</a></p>' },
      { _id: 'b2', src: '../../etc/secret.png', remote: 'https://example.com/ignored.png' }
    ]);
    await packager.packagePwa(root, { courseId: 'x', version: 'v3' });
    const errors = (await run({ allowedUrls: ['https://example.com/ignored.png', 'https://example.com/x'] })).errors;
    assert(errors.some(e => /blocks\.json does not exist: assets\/missing\.png/.test(e)));
    assert(errors.some(e => /does not exist: assets\/also-missing\.jpg\?x=1/.test(e)));
    assert(errors.some(e => /escapes the package/.test(e)));
    assert.strictEqual(errors.some(e => /components\.json/.test(e)), false);
  });

  it('warns about oversized files, packages and precache lists', async function () {
    await makePackage();
    const r = await run({ limits: { maxFileBytes: 1, maxTotalBytes: 10, maxPrecacheFiles: 2 } });
    assert.deepStrictEqual(r.errors, []);
    const w = r.warnings.join('\n');
    assert(/Large file/.test(w));
    assert(/Package is/.test(w) || /MB/.test(w));
    assert(/Precache lists/.test(w));
  });

  describe('as the export gate (jobRunner)', function () {
    let work;
    beforeEach(async function () {
      work = fs.mkdtempSync(path.join(os.tmpdir(), 'pwa-gate-'));
      const build = path.join(work, 'build');
      await fs.outputFile(path.join(build, 'index.html'), '<html><head></head><body></body></html>');
      await fs.outputJson(path.join(build, 'course', 'config.json'), { _defaultLanguage: 'en' });
      await fs.outputJson(path.join(build, 'course', 'en', 'course.json'), { title: 'Gate' });
      await fs.outputJson(path.join(build, 'course', 'en', 'blocks.json'), [{ _id: 'b', _graphic: { src: 'assets/missing.png' } }]);
    });
    afterEach(function () { fs.removeSync(work); });

    const deps = () => ({
      getBuildFolder: () => path.join(work, 'build'),
      getJobsRoot: () => path.join(work, 'jobs'),
      publish: async () => {}
    });

    it('blocks the zip when the validator reports errors, and writes the zip once they are fixed', async function () {
      const { runJob } = load('jobRunner');
      const failed = await runJob({ courseId: COURSE_ID, tenantId: 't', mode: 'export', deps: deps() });
      assert.strictEqual(failed.status, 'failed');
      assert.strictEqual(failed.zipFile, undefined);
      assert(failed.report.validation.errors.some(e => /assets\/missing\.png/.test(e)));
      assert.deepStrictEqual(fs.existsSync(path.join(work, 'jobs')) ? fs.readdirSync(path.join(work, 'jobs')) : [], [], 'staging removed after a failed gate');

      await fs.outputFile(path.join(work, 'build', 'assets', 'missing.png'), 'PNG');
      const ok = await runJob({ courseId: COURSE_ID, tenantId: 't', mode: 'export', deps: deps() });
      assert.strictEqual(ok.status, 'completed');
      const names = new AdmZip(ok.zipFile).getEntries().map(e => e.entryName);
      ['sw.js', 'manifest.webmanifest', 'pwa-report.json', 'pwa-report.html', 'README-offline.txt', 'assets/missing.png'].forEach(n => assert(names.includes(n), n));
    });
  });
});
