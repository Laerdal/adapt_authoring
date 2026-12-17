// M3: turns the rewritten staging package into an installable, offline-capable PWA.
// Works ONLY on the staged copy (never BUILD_FOLDER):
//   - disables SCORM/xAPI/UES/analytics/AI tutor in the course JSON (offline tracking decision)
//   - adds a localStorage based progress/bookmark script
//   - writes icons, manifest.webmanifest and sw.js, and injects both into index.html
const fs = require('fs-extra');
const path = require('path');

const TEMPLATE_DIR = path.join(__dirname, 'templates');
const DEFAULT_THEME_COLOR = '#005a9c';
const THEME_COLOR_KEYS = ['primary-color', 'primary', 'link', 'brand-color', 'brand-primary'];
const LOGO_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.svg']);

const ICONS = [
  { file: 'icons/icon-192.png', size: 192, purpose: 'any' },
  { file: 'icons/icon-512.png', size: 512, purpose: 'any' },
  { file: 'icons/icon-512-maskable.png', size: 512, purpose: 'maskable' }
];

// Course JSON keys of tracking/analytics extensions that cannot work offline. Includes every key the
// Tracking & Analytics settings page writes (_spoor, _xapi, _hyper, _uesAnalytics, _googleAnalytics,
// _hotjarAnalytics) plus legacy aliases.
const TRACKING_KEYS = [
  { re: /^_spoor$/i, services: ['scorm'], category: 'scorm' },
  { re: /^_xapi$/i, services: ['xapi-lrs'], category: 'tracking' },
  { re: /^_(eventStoreAnalytics|ues)/i, services: ['ues-event-store', 'ues-token-endpoint'], category: 'analytics' },
  { re: /^_(googleAnalytics|ga|analytics)$/i, services: ['google-analytics'], category: 'analytics' },
  { re: /^_hyper$/i, services: ['hyperbridge'], category: 'tracking' }, // HyperBridge LMS tracking (trackingAnalyticsPage.tsx)
  { re: /^_hotjar(Analytics)?$/i, services: ['hotjar'], category: 'analytics' },
  { re: /^_(googleOptimize|optimize)$/i, services: ['google-optimize'], category: 'analytics' },
  { re: /^_(aiTutor|tutor)/i, services: ['ai-tutor'], category: 'ai' }
];

async function listAllFiles(root) {
  const out = [];
  async function walk(dir) {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(abs);
      else if (entry.isFile()) out.push(path.relative(root, abs).split(path.sep).join('/'));
    }
  }
  await walk(root);
  return out.sort();
}

async function readJsonIfExists(file) {
  try { return await fs.readJson(file); } catch (e) { return null; }
}

function stripHtml(value) {
  return String(value || '').replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
}

function findThemeColor(themeVariables) {
  const isColor = v => typeof v === 'string' && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(v.trim());
  let found = null;
  (function walk(obj) {
    if (!obj || typeof obj !== 'object' || found) return;
    for (const k of THEME_COLOR_KEYS) {
      if (isColor(obj[k])) { found = obj[k].trim(); return; }
    }
    Object.keys(obj).forEach(k => walk(obj[k]));
  })(themeVariables);
  return found;
}

/** Title + theme colour + language from the staged course JSON. */
async function readCourseInfo(root) {
  const config = await readJsonIfExists(path.join(root, 'course', 'config.json')) || {};
  const lang = config._defaultLanguage || 'en';
  const course = await readJsonIfExists(path.join(root, 'course', lang, 'course.json')) || {};
  const title = stripHtml(course.title || course.displayTitle) || 'Adapt Course';
  return { lang, title, themeColor: findThemeColor(course.themeVariables) || DEFAULT_THEME_COLOR };
}

function isRemoteUrlString(v) {
  return typeof v === 'string' && /^(https?:)?\/\//i.test(v.trim());
}

/**
 * Switch off tracking extensions in the STAGED course JSON.
 * @returns {Promise<{file:string,key:string,services:string[],category:string,urlsCleared:number}[]>}
 */
async function disableOfflineTracking(root) {
  const disabled = [];
  const files = (await listAllFiles(root)).filter(f =>
    f === 'course/config.json' || /^course\/[^/]+\/course\.json$/.test(f));
  for (const rel of files) {
    const abs = path.join(root, ...rel.split('/'));
    let data;
    try { data = await fs.readJson(abs); } catch (e) { continue; }
    if (!data || typeof data !== 'object' || Array.isArray(data)) continue;
    let changed = false;
    for (const key of Object.keys(data)) {
      const rule = TRACKING_KEYS.find(r => r.re.test(key));
      if (!rule || !data[key] || typeof data[key] !== 'object' || Array.isArray(data[key])) continue;
      let cleared = 0;
      (function clear(obj) {
        Object.keys(obj).forEach(k => {
          if (isRemoteUrlString(obj[k])) { obj[k] = ''; cleared++; }
          else if (obj[k] && typeof obj[k] === 'object') clear(obj[k]);
        });
      })(data[key]);
      data[key]._isEnabled = false;
      changed = true;
      disabled.push({ file: rel, key, services: rule.services, category: rule.category, urlsCleared: cleared });
    }
    if (changed) await fs.writeFile(abs, JSON.stringify(data, null, 2));
  }
  return disabled;
}

async function findLogo(root) {
  const files = await listAllFiles(root);
  return files.find(f =>
    /(^|\/)assets\//.test(f) && !f.startsWith('offline-assets/') &&
    /logo|favicon|app-?icon/i.test(path.posix.basename(f)) && LOGO_EXT.has(path.posix.extname(f).toLowerCase())) || null;
}

const DEFAULT_ICON_DIR = path.join(TEMPLATE_DIR, 'icons');
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Read the real pixel size from a PNG header (the filenames of the bundled icons are not exact). */
function pngSize(buf) {
  if (buf.length < 24 || !buf.slice(0, 8).equals(PNG_SIGNATURE)) throw new Error('not a PNG');
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

/** Copy the bundled default icon set (lib/pwa/templates/icons) into the package. */
async function copyDefaultIcons(root) {
  const names = (await fs.readdir(DEFAULT_ICON_DIR)).filter(n => /.png$/i.test(n));
  const list = [];
  for (const name of names) {
    const buf = await fs.readFile(path.join(DEFAULT_ICON_DIR, name));
    const { width, height } = pngSize(buf);
    await fs.writeFile(path.join(root, 'icons', name), buf);
    list.push({ file: 'icons/' + name, width, height, purpose: 'any' });
  }
  return list.sort((a, b) => a.width - b.width);
}

/**
 * Write the PWA icons. The bundled default icon set is used unless the course has a usable logo
 * (and the native sharp module can be loaded to resize it).
 * @returns {Promise<{warnings: string[], usedLogo: string|null, icons: object[]}>}
 */
async function generateIcons(root, { themeColor, logoPath }) {
  const warnings = [];
  await fs.ensureDir(path.join(root, 'icons'));

  if (logoPath) {
    try {
      // sharp is native and can fail to load (e.g. a DLL conflict inside the server process).
      const sharp = require('sharp');
      const logoBuffer = await fs.readFile(path.join(root, ...logoPath.split('/')));
      await sharp(logoBuffer).metadata();
      const icons = [];
      for (const icon of ICONS) {
        const out = path.join(root, ...icon.file.split('/'));
        const inner = Math.round(icon.size * (icon.purpose === 'maskable' ? 0.6 : 0.9));
        const resized = await sharp(logoBuffer).resize(inner, inner, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
        const background = icon.purpose === 'maskable' ? themeColor : { r: 255, g: 255, b: 255, alpha: 0 };
        await sharp({ create: { width: icon.size, height: icon.size, channels: 4, background } })
          .composite([{ input: resized, gravity: 'center' }]).png().toFile(out);
        icons.push({ file: icon.file, width: icon.size, height: icon.size, purpose: icon.purpose });
      }
      return { warnings, usedLogo: logoPath, icons };
    } catch (e) {
      warnings.push(`Course logo ${logoPath} could not be used for the app icon (${String(e.message).split('\n')[0]}); using the default icons.`);
    }
  }
  return { warnings, usedLogo: null, icons: await copyDefaultIcons(root) };
}

function buildManifest({ title, themeColor }, icons = []) {
  return {
    name: title,
    short_name: title.length > 12 ? title.slice(0, 12).trim() : title,
    description: `${title} (offline course)`,
    start_url: './index.html',
    scope: './',
    display: 'standalone',
    background_color: '#ffffff',
    theme_color: themeColor,
    icons: icons.map(i => ({ src: i.file, sizes: `${i.width}x${i.height}`, type: 'image/png', purpose: i.purpose }))
  };
}

const REGISTER_SNIPPET =
  "<script>if ('serviceWorker' in navigator) { window.addEventListener('load', function () { " +
  "navigator.serviceWorker.register('sw.js', { scope: './' }); }); }</script>";

/** Inject manifest link, theme colour, progress script and SW registration into index.html. Idempotent. */
async function injectIntoIndex(root, { themeColor, appleIcon = 'icons/icon-192.png' }) {
  const file = path.join(root, 'index.html');
  let html = await fs.readFile(file, 'utf8');
  if (/rel=["']manifest["']/i.test(html)) return false;
  const block = [
    '<link rel="manifest" href="manifest.webmanifest">',
    `<meta name="theme-color" content="${themeColor}">`,
    `<link rel="apple-touch-icon" href="${appleIcon}">`,
    '<script src="offline-progress.js"></script>',
    REGISTER_SNIPPET
  ].map(l => '    ' + l).join('\n') + '\n  ';
  if (/<\/head>/i.test(html)) html = html.replace(/<\/head>/i, () => block + '</head>');
  else html = block + html;
  await fs.writeFile(file, html);
  return true;
}

function encodePath(p) {
  return p.split('/').map(encodeURIComponent).join('/');
}

async function buildServiceWorker(root, { version, files }) {
  const template = await fs.readFile(path.join(TEMPLATE_DIR, 'sw.js'), 'utf8');
  const precache = files.filter(f => f !== 'sw.js').map(encodePath);
  const sw = template
    .replace('__VERSION__', () => version)
    .replace('__PRECACHE__', () => JSON.stringify(precache));
  await fs.writeFile(path.join(root, 'sw.js'), sw);
  return precache;
}

/**
 * @param {string} root staged package folder
 * @param {{courseId:string, version?:string, now?:()=>Date, log?:(m:string)=>void}} opts
 */
async function packagePwa(root, opts = {}) {
  const log = opts.log || (() => {});
  const now = opts.now || (() => new Date());
  const version = opts.version || now().toISOString().replace(/[^0-9]/g, '').slice(0, 14);
  const warnings = [];

  const disabled = await disableOfflineTracking(root);
  disabled.forEach(d => log(`Disabled ${d.key} in ${d.file} (${d.urlsCleared} endpoint URL(s) removed)`));

  const info = await readCourseInfo(root);
  const storageKey = `adapt-offline-progress:${opts.courseId || info.title}`;
  const progress = (await fs.readFile(path.join(TEMPLATE_DIR, 'offline-progress.js'), 'utf8'))
    .replace('__STORAGE_KEY__', () => storageKey.replace(/\\/g, '\\\\').replace(/'/g, "\\'"));
  await fs.writeFile(path.join(root, 'offline-progress.js'), progress);

  const icons = await generateIcons(root, { themeColor: info.themeColor, logoPath: await findLogo(root) });
  warnings.push(...icons.warnings);

  const manifest = buildManifest(info, icons.icons);
  const appleIcon = (icons.icons.find(i => i.purpose === 'any' && i.width >= 180) || icons.icons[0] || {}).file;
  await fs.writeFile(path.join(root, 'manifest.webmanifest'), JSON.stringify(manifest, null, 2));
  await injectIntoIndex(root, Object.assign({}, info, appleIcon ? { appleIcon } : {}));

  const files = await listAllFiles(root);
  const precache = await buildServiceWorker(root, { version, files });
  log(`Service worker ${version} precaches ${precache.length} files`);

  return { manifest, precache, version, disabled, warnings, info, usedLogo: icons.usedLogo };
}

module.exports = {
  packagePwa,
  disableOfflineTracking,
  generateIcons,
  buildManifest,
  injectIntoIndex,
  buildServiceWorker,
  readCourseInfo,
  findThemeColor,
  findLogo,
  listAllFiles,
  ICONS,
  TEMPLATE_DIR
};
