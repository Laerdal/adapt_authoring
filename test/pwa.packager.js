const assert = require('assert');
const fs = require('fs-extra');
const os = require('os');
const path = require('path');
const vm = require('vm');
const sharp = require('sharp');
const { createLoader, plain } = require('./pwa.loader');

describe('pwa packager', function () {
  this.timeout(10000);
  const load = createLoader();
  const packager = load('pwaPackager');
  let root;

  beforeEach(async function () {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'pwa-packager-'));
    await fs.outputFile(path.join(root, 'index.html'), '<!doctype html><html><head><title>x</title></head><body></body></html>');
    await fs.outputJson(path.join(root, 'course', 'config.json'), {
      _defaultLanguage: 'en',
      _spoor: { _isEnabled: true, _tracking: { _shouldSubmitScore: true } },
      _xapi: { _isEnabled: true, _endpoint: 'https://lrs.example.com/xapi/', _auth: { token: 'https://ues.example.com/token' } },
      _eventStoreAnalytics: { _isEnabled: true, _items: [{ url: 'https://ues.example.com/events' }] },
      _aiTutor: { _isEnabled: true, endpoint: '//tutor.example.com/ask' },
      _hotjar: { siteId: 5 },
      _start: { _isEnabled: true },
      _accessibility: { _isEnabled: true }
    });
    await fs.outputJson(path.join(root, 'course', 'en', 'course.json'), {
      title: '<p>Basic &amp; Advanced Life Support</p>',
      themeVariables: { _global: { link: '#112233', 'primary-color': '#AA00BB' } }
    });
    await fs.outputFile(path.join(root, 'adapt', 'js', 'a.js'), 'var a=1;');
  });

  afterEach(function () { fs.removeSync(root); });

  it('disables tracking extensions in the staged JSON only, clears their endpoints and reports what it did', async function () {
    const disabled = plain(await packager.disableOfflineTracking(root));
    const cfg = fs.readJsonSync(path.join(root, 'course', 'config.json'));
    ['_spoor', '_xapi', '_eventStoreAnalytics', '_aiTutor', '_hotjar'].forEach(k => assert.strictEqual(cfg[k]._isEnabled, false, k));
    assert.strictEqual(cfg._xapi._endpoint, '');
    assert.strictEqual(cfg._xapi._auth.token, '');
    assert.strictEqual(cfg._eventStoreAnalytics._items[0].url, '');
    assert.strictEqual(cfg._aiTutor.endpoint, '');
    assert.strictEqual(cfg._spoor._tracking._shouldSubmitScore, true, 'non-URL settings are preserved');
    assert.strictEqual(cfg._start._isEnabled, true, 'unrelated extensions are untouched');
    assert.strictEqual(cfg._accessibility._isEnabled, true);
    const byKey = Object.fromEntries(disabled.map(d => [d.key, d]));
    assert.deepStrictEqual(byKey._xapi.services, ['xapi-lrs']);
    assert.strictEqual(byKey._xapi.urlsCleared, 2);
    assert.deepStrictEqual(byKey._eventStoreAnalytics.services, ['ues-event-store', 'ues-token-endpoint']);
    assert.deepStrictEqual(byKey._spoor.services, ['scorm']);
  });

  it('reads the title (HTML stripped) and the theme colour from theme variables, with a default fallback', async function () {
    const info = await packager.readCourseInfo(root);
    assert.strictEqual(info.title, 'Basic & Advanced Life Support');
    assert.strictEqual(info.themeColor, '#AA00BB');
    await fs.outputJson(path.join(root, 'course', 'en', 'course.json'), { title: 'T' });
    assert.strictEqual((await packager.readCourseInfo(root)).themeColor, '#005a9c');
    assert.strictEqual(packager.findThemeColor({ link: 'not-a-colour' }), null);
  });

  it('writes manifest, valid PNG icons, offline-progress.js, injects index.html (idempotently) and a precaching sw.js', async function () {
    const result = await packager.packagePwa(root, { courseId: 'abc', version: 'v9' });
    const manifest = fs.readJsonSync(path.join(root, 'manifest.webmanifest'));
    assert.strictEqual(manifest.name, 'Basic & Advanced Life Support');
    assert.strictEqual(manifest.short_name, 'Basic & Adva');
    assert.strictEqual(manifest.start_url, './index.html');
    assert.strictEqual(manifest.scope, './');
    assert.strictEqual(manifest.display, 'standalone');
    assert.strictEqual(manifest.theme_color, '#AA00BB');
    // default icon set bundled in lib/pwa/templates/icons; sizes come from the real PNG dimensions
    assert.strictEqual(manifest.icons.length, 8);
    assert(manifest.icons.every(i => i.purpose === 'any' && i.type === 'image/png'));
    ['icons/icon-72x72.png', 'icons/icon-192x192.png', 'icons/icon-512x512.png'].forEach(f =>
      assert(manifest.icons.some(i => i.src === f), f + ' is in the manifest'));
    assert(manifest.icons.some(i => parseInt(i.sizes, 10) >= 192) && manifest.icons.some(i => parseInt(i.sizes, 10) >= 512));
    for (const icon of manifest.icons) {
      const meta = await sharp(path.join(root, icon.src)).metadata();
      assert.strictEqual(meta.format, 'png');
      assert.strictEqual(`${meta.width}x${meta.height}`, icon.sizes);
    }
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    assert(html.includes('<link rel="manifest" href="manifest.webmanifest">'));
    assert(html.includes('<meta name="theme-color" content="#AA00BB">'));
    assert(html.includes('<link rel="apple-touch-icon" href="icons/icon-152x152.png">'));
    assert(html.includes('<script src="offline-progress.js"></script>'));
    assert(html.includes("register('sw.js'"));
    assert(html.indexOf('manifest.webmanifest') < html.indexOf('</head>'));
    assert.strictEqual(await packager.injectIntoIndex(root, { themeColor: '#000000' }), false, 'second injection is a no-op');
    assert.strictEqual((html.match(/rel="manifest"/g) || []).length, 1);

    const progress = fs.readFileSync(path.join(root, 'offline-progress.js'), 'utf8');
    assert(progress.includes("'adapt-offline-progress:abc'"));
    assert.doesNotThrow(() => new vm.Script(progress));

    const sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
    assert.doesNotThrow(() => new vm.Script(sw));
    assert(sw.includes("const VERSION = 'v9';"));
    const list = JSON.parse(/const PRECACHE = (\[.*\]);/.exec(sw)[1]);
    ['index.html', 'manifest.webmanifest', 'offline-progress.js', 'icons/icon-192x192.png', 'adapt/js/a.js', 'course/config.json'].forEach(f => assert(list.includes(f), f));
    assert(!list.includes('sw.js'));
    assert.deepStrictEqual(plain(result.precache), list);
    assert.strictEqual(result.disabled.length, 5);
  });

  it('uses the course logo for the icons when one exists and falls back with a warning if it is unusable', async function () {
    const logo = path.join(root, 'course', 'en', 'assets', 'logo-main.png');
    await fs.ensureDir(path.dirname(logo));
    await sharp({ create: { width: 300, height: 100, channels: 4, background: { r: 200, g: 0, b: 0, alpha: 1 } } }).png().toFile(logo);
    assert.strictEqual(await packager.findLogo(root), 'course/en/assets/logo-main.png');
    const res = await packager.packagePwa(root, { courseId: 'abc' });
    assert.strictEqual(res.usedLogo, 'course/en/assets/logo-main.png');
    const { data, info } = await sharp(path.join(root, 'icons', 'icon-512-maskable.png')).raw().toBuffer({ resolveWithObject: true });
    const centre = (Math.floor(info.height / 2) * info.width + Math.floor(info.width / 2)) * info.channels;
    assert.strictEqual(data[centre], 200, 'logo pixels are in the middle of the maskable icon');

    await fs.writeFile(logo, 'this is not an image');
    const bad = await packager.packagePwa(root, { courseId: 'abc' });
    assert.strictEqual(bad.usedLogo, null);
    assert(plain(bad.warnings).some(w => /logo/i.test(w)));
    assert.strictEqual(plain((await packager.packagePwa(root, { courseId: 'abc' })).manifest.icons).length, 8, 'falls back to the default icon set');
    assert((await sharp(path.join(root, 'icons', 'icon-192x192.png')).metadata()).format === 'png');
  });
});
