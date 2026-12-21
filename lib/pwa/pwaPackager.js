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

const APPLE_ICON = { file: 'icons/apple-touch-icon.png', size: 180 };
const UPLOADED_MIN_AS_IS = 192;

/** Resize a square uploaded icon into the any / maskable / apple icon set. Needs sharp. */
async function renderUploadedIcons(sharp, root, buffer, themeColor) {
  await sharp(buffer).metadata(); // throws for a corrupt image
  const icons = [];
  for (const icon of ICONS) {
    const out = path.join(root, ...icon.file.split('/'));
    if (icon.purpose === 'maskable') {
      // maskable icons need a safe zone: shrink the artwork onto a solid theme-coloured square
      const inner = Math.round(icon.size * 0.7);
      const resized = await sharp(buffer).resize(inner, inner, { fit: 'cover' }).png().toBuffer();
      await sharp({ create: { width: icon.size, height: icon.size, channels: 4, background: themeColor } })
        .composite([{ input: resized, gravity: 'center' }]).png().toFile(out);
    } else {
      await sharp(buffer).resize(icon.size, icon.size, { fit: 'cover' }).png().toFile(out);
    }
    icons.push({ file: icon.file, width: icon.size, height: icon.size, purpose: icon.purpose });
  }
  // iOS ignores transparency (renders it black), so the apple icon is flattened onto white
  await sharp(buffer).resize(APPLE_ICON.size, APPLE_ICON.size, { fit: 'cover' })
    .flatten({ background: '#ffffff' }).png().toFile(path.join(root, ...APPLE_ICON.file.split('/')));
  return icons;
}

/**
 * Write the PWA icons. Precedence: uploaded icon > course logo > bundled default icon set.
 * sharp is native and can fail to load inside the server process (ERR_DLOPEN_FAILED), so it is required
 * lazily and every use has a fallback; icon problems only ever produce a warning, never a failed export:
 *   - uploaded icon + sharp: resized to 192/512/maskable + apple 180
 *   - uploaded PNG >= 192px square, no sharp: written as-is, declaring its real size
 *   - otherwise: the next source in the precedence list (finally the bundled defaults) + a warning
 * @param {{themeColor:string, logoPath?:string|null, uploadedIcon?:{buffer:Buffer,format:string,width:number,height:number}|null,
 *          sharpLoader?:()=>object}} opts
 * @returns {Promise<{warnings: string[], usedLogo: string|null, icons: object[], appleIcon: string|null, source: string, mode: string}>}
 */
async function generateIcons(root, { themeColor, logoPath, uploadedIcon, sharpLoader = () => require('sharp') }) {
  const warnings = [];
  await fs.ensureDir(path.join(root, 'icons'));

  let sharp;
  let sharpError = null;
  const getSharp = () => {
    if (sharp === undefined) {
      try { sharp = sharpLoader(); } catch (e) { sharp = null; sharpError = e; }
    }
    return sharp;
  };
  const firstLine = e => String((e && e.message) || e).split('\n')[0];

  if (uploadedIcon) {
    let failure = null;
    if (getSharp()) {
      try {
        const icons = await renderUploadedIcons(sharp, root, uploadedIcon.buffer, themeColor);
        return { warnings, usedLogo: null, icons, appleIcon: APPLE_ICON.file, source: 'uploaded', mode: 'resized' };
      } catch (e) { failure = firstLine(e); }
    } else {
      failure = `image processing is not available on the server: ${firstLine(sharpError)}`;
    }
    // as-is only when sharp is unavailable (a sharp failure on a loadable sharp means the image itself is bad)
    if (!sharp && uploadedIcon.format === 'png' && uploadedIcon.width === uploadedIcon.height && uploadedIcon.width >= UPLOADED_MIN_AS_IS) {
      // declare the real size read from the PNG header
      const { width, height } = pngSize(uploadedIcon.buffer);
      const file = `icons/app-icon-${width}x${height}.png`;
      await fs.writeFile(path.join(root, ...file.split('/')), uploadedIcon.buffer);
      return { warnings, usedLogo: null, icons: [{ file, width, height, purpose: 'any' }], appleIcon: file, source: 'uploaded', mode: 'as-is' };
    }
    warnings.push(`The uploaded app icon could not be used (${failure}); using the ${logoPath ? 'course logo or ' : ''}default icons.`);
  }

  if (logoPath) {
    try {
      const sharpModule = getSharp();
      if (!sharpModule) throw sharpError || new Error('sharp is not available');
      const logoBuffer = await fs.readFile(path.join(root, ...logoPath.split('/')));
      await sharpModule(logoBuffer).metadata();
      const icons = [];
      for (const icon of ICONS) {
        const out = path.join(root, ...icon.file.split('/'));
        const inner = Math.round(icon.size * (icon.purpose === 'maskable' ? 0.6 : 0.9));
        const resized = await sharpModule(logoBuffer).resize(inner, inner, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
        const background = icon.purpose === 'maskable' ? themeColor : { r: 255, g: 255, b: 255, alpha: 0 };
        await sharpModule({ create: { width: icon.size, height: icon.size, channels: 4, background } })
          .composite([{ input: resized, gravity: 'center' }]).png().toFile(out);
        icons.push({ file: icon.file, width: icon.size, height: icon.size, purpose: icon.purpose });
      }
      return { warnings, usedLogo: logoPath, icons, appleIcon: null, source: 'course-logo', mode: 'resized' };
    } catch (e) {
      warnings.push(`Course logo ${logoPath} could not be used for the app icon (${firstLine(e)}); using the default icons.`);
    }
  }
  return { warnings, usedLogo: null, icons: await copyDefaultIcons(root), appleIcon: null, source: 'default', mode: 'bundled' };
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

// Registers the service worker on load, unless offline-landing.js took over (window.adaptPwaManualSave):
// then registration is triggered by the learner's "Save for offline" click (or silently on later visits).
// The registration function is exposed as window.adaptPwaRegisterSw for that script.
const REGISTER_SNIPPET =
  "<script>if ('serviceWorker' in navigator) { window.adaptPwaRegisterSw = function () { " +
  "return navigator.serviceWorker.register('sw.js', { scope: './' }); }; " +
  "window.addEventListener('load', function () { if (!window.adaptPwaManualSave) { window.adaptPwaRegisterSw(); } }); }</script>";

const escapeHtml = v => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** Inject manifest link, theme colour, progress script and SW registration into index.html. Idempotent. */
async function injectIntoIndex(root, { themeColor, appleIcon = 'icons/icon-192.png', appName = null, landing = false }) {
  const file = path.join(root, 'index.html');
  let html = await fs.readFile(file, 'utf8');
  if (/rel=["']manifest["']/i.test(html)) return false;
  const named = appName ? escapeHtml(appName) : null;
  const titleRe = /<title[^>]*>[\s\S]*?<\/title>/i;
  if (named && titleRe.test(html)) html = html.replace(titleRe, () => `<title>${named}</title>`);
  const addTitle = named && !titleRe.test(html);
  const block = [
    '<link rel="manifest" href="manifest.webmanifest">',
    `<meta name="theme-color" content="${themeColor}">`,
    `<link rel="apple-touch-icon" href="${appleIcon}">`
  ].concat(named ? [
    `<meta name="apple-mobile-web-app-title" content="${named}">`,
    `<meta name="application-name" content="${named}">`
  ] : [], addTitle ? [`<title>${named}</title>`] : [], [
    '<script src="offline-progress.js"></script>',
    REGISTER_SNIPPET
  ], landing ? ['<script src="offline-landing.js" defer></script>'] : []).map(l => '    ' + l).join('\n') + '\n  ';
  if (/<\/head>/i.test(html)) html = html.replace(/<\/head>/i, () => block + '</head>');
  else html = block + html;
  await fs.writeFile(file, html);
  return true;
}

function isDotPath(p) {
  return p.split('/').some(seg => seg.startsWith('.'));
}

function encodePath(p) {
  return p.split('/').map(encodeURIComponent).join('/');
}

async function buildServiceWorker(root, { version, files }) {
  const template = await fs.readFile(path.join(TEMPLATE_DIR, 'sw.js'), 'utf8');
  // never precache dotfiles / dot-directories: hosts may deny them and one failed request rejects cache.addAll
  const precache = files.filter(f => f !== 'sw.js' && !isDotPath(f)).map(encodePath);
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
  const courseTitle = info.title;
  if (opts.appName) info.title = opts.appName; // the user supplied app name wins over the course title
  const storageKey = `adapt-offline-progress:${opts.courseId || info.title}`;
  const progress = (await fs.readFile(path.join(TEMPLATE_DIR, 'offline-progress.js'), 'utf8'))
    .replace('__STORAGE_KEY__', () => storageKey.replace(/\\/g, '\\\\').replace(/'/g, "\\'"));
  await fs.writeFile(path.join(root, 'offline-progress.js'), progress);

  const icons = await generateIcons(root, {
    themeColor: info.themeColor,
    logoPath: await findLogo(root),
    uploadedIcon: opts.icon || null,
    sharpLoader: opts.sharpLoader
  });
  warnings.push(...icons.warnings);

  // Optional learner landing overlay ("Save for offline" / Saving... / Ready / Retry), see templates/offline-landing.js.
  // OFF by default: the course launches straight away and the service worker registers itself on load.
  if (opts.learnerLanding) {
    const landingSource = await fs.readFile(path.join(TEMPLATE_DIR, 'offline-landing.js'), 'utf8');
    await fs.writeFile(path.join(root, 'offline-landing.js'),
      landingSource.replace('__APP_NAME_JSON__', () => JSON.stringify(info.title).replace(/</g, '\\u003c')));
  }

  const manifest = buildManifest(info, icons.icons);
  const appleIcon = icons.appleIcon || (icons.icons.find(i => i.purpose === 'any' && i.width >= 180) || icons.icons[0] || {}).file;
  await fs.writeFile(path.join(root, 'manifest.webmanifest'), JSON.stringify(manifest, null, 2));
  await injectIntoIndex(root, Object.assign({}, info, { appName: opts.appName || null, landing: !!opts.learnerLanding }, appleIcon ? { appleIcon } : {}));

  const files = await listAllFiles(root);
  const precache = await buildServiceWorker(root, { version, files });
  log(`Service worker ${version} precaches ${precache.length} files`);

  return {
    manifest, precache, version, disabled, warnings, info, usedLogo: icons.usedLogo,
    appName: info.title, courseTitle, iconSource: icons.source, iconMode: icons.mode
  };
}

module.exports = {
  packagePwa,
  disableOfflineTracking,
  generateIcons,
  buildManifest,
  APPLE_ICON,
  injectIntoIndex,
  buildServiceWorker,
  readCourseInfo,
  findThemeColor,
  findLogo,
  listAllFiles,
  ICONS,
  TEMPLATE_DIR
};
