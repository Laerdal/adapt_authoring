// Static validation gate for a finished PWA package (runs before zipping).
// Errors block the export, warnings are recorded in the report. No browser, no network.
const fs = require('fs-extra');
const path = require('path');
const vm = require('vm');
const { Parser } = require('htmlparser2');

const { analyzeBuild } = require('./analyzer');
const { scanCss } = require('./analyzer');
const { TYPE_BY_EXT, getExt, extractCssUrls } = require('./urlUtils');
const { foundInLabel } = require('./report');

const DEFAULT_LIMITS = {
  maxTotalBytes: 500 * 1024 * 1024,
  maxFileBytes: 50 * 1024 * 1024,
  maxPrecacheFiles: 5000
};
const NON_PRECACHED = new Set(['sw.js', 'pwa-report.json', 'pwa-report.html', 'README-offline.txt']);
const REQUIRED_MANIFEST = ['name', 'short_name', 'start_url', 'scope', 'display', 'theme_color', 'icons'];
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
// asset-like extensions whose existence we verify for references in course JSON
const CHECKED_EXT = new Set(Object.keys(TYPE_BY_EXT).filter(e => !['json', 'txt', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx'].includes(e)));

function isLocalCandidate(raw) {
  if (typeof raw !== 'string') return false;
  const v = raw.trim();
  if (!v || /\s/.test(v) || /[<>{}"'`]/.test(v)) return false;
  if (/^([a-z][a-z0-9+.-]*:|\/\/|#|\/)/i.test(v)) return false; // scheme, protocol-relative, fragment, root-absolute
  return CHECKED_EXT.has(path.posix.extname(v.split(/[?#]/)[0]).replace('.', '').toLowerCase());
}

// Course JSON fields that hold an asset path in Adapt courses (_graphic.src/large/small, _media.mp4/webm/ogv/
// poster/cc[]._src, _transcriptLink, _backgroundImage, _icon, _document, ...). Titles, alt text, bodies and
// other prose are NOT resource fields, so a string such as alt: "diagram.png" is never existence-checked.
const RESOURCE_KEY = new RegExp(
  '^_?(src|source|poster|mp4|webm|ogv|ogg|mp3|wav|m4a|vtt|srt|large|xlarge|medium|small|xsmall|image|img|icon|logo|' +
  'file|pdf|document|video|audio|href|url|link|path|thumb|thumbnail|background|graphic|asset)$' +
  '|(src|image|img|icon|poster|logo|file|url|path|link|source|document)$', 'i');

/**
 * Relative asset references (as the runtime sees them: relative to index.html) inside a JSON value.
 * Only (a) strings stored under a resource field and (b) resource attributes inside HTML strings are returned.
 */
function collectJsonAssetRefOwners(value) {
  const out = new Map(); // ref -> _id of the content item that uses it ('' when it is not inside one)
  let owner = '';
  const add = v => { if (isLocalCandidate(v) && !out.has(v.trim())) out.set(v.trim(), owner); };
  const addHtml = (html) => {
    const parser = new Parser({
      onopentag(name, a) {
        add(a.src); add(a.poster); add(a['data-src']);
        if (a.srcset) a.srcset.split(',').forEach(p => add(p.trim().split(/\s+/)[0]));
        if (name === 'link' || name === 'a' || name === 'area') add(a.href);
        if (name === 'object') add(a.data);
        if (a.style) extractCssUrls(a.style).forEach(i => add(i.raw));
      }
    }, { decodeEntities: true });
    parser.write(html);
    parser.end();
  };
  (function walk(v, key, nearestId) {
    owner = nearestId;
    if (typeof v === 'string') {
      if (key && RESOURCE_KEY.test(key) && isLocalCandidate(v)) add(v);
      else if (v.includes('<') && v.includes('>')) addHtml(v);
    } else if (Array.isArray(v)) v.forEach(item => walk(item, key, nearestId));
    else if (v && typeof v === 'object') {
      const id = v._id ? String(v._id) : nearestId;
      Object.keys(v).forEach(k => walk(v[k], k, id));
    }
  })(value, '', '');
  return out;
}

function collectJsonAssetRefs(value) {
  return Array.from(collectJsonAssetRefOwners(value).keys());
}

async function listFilesRaw(root) {
  const out = [];
  async function walk(dir) {
    for (const e of await fs.readdir(dir, { withFileTypes: true })) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) await walk(abs);
      else if (e.isFile()) out.push(path.relative(root, abs).split(path.sep).join('/'));
    }
  }
  await walk(root);
  return out.sort();
}

/** course/config.json and course/<lang>/<collection>.json (course, contentObjects, articles, blocks, components, ...). */
function isAdaptCollectionJson(rel) {
  if (!/^course\/(config\.json|[^/]+\/[^/]+\.json)$/.test(rel)) return false;
  return !['content.json', 'h5p.json'].includes(path.posix.basename(rel));
}

function decodePath(p) {
  try { return decodeURIComponent(p); } catch (e) { return p; }
}

/**
 * Content checks that need neither packaging nor a rewrite: Adapt collection JSON parses and every local asset
 * it references exists (paths are index.html-relative). Remote URLs are never candidates, so references that the
 * export will download are not reported. Used by the readiness check (analyze mode) and by validatePwaPackage.
 * Only Adapt collection JSON is index.html-relative. JSON inside embedded packages (H5P content.json etc.,
 * copied under course/<lang>/assets/) resolves against its own base, so it is not checked here.
 * @param {string} root staged folder
 * @param {string[]} [files] relative file list (listed when omitted)
 * @returns {Promise<string[]>} error messages
 */
async function validateCourseAssets(root, files) {
  return (await scanCourseAssets(root, files)).map(f => f.message);
}

/**
 * Same checks as validateCourseAssets, but each finding also says which content item owns the reference
 * ({message, file, ownerId}) so the readiness UI can point at the item that really uses the file.
 */
async function scanCourseAssets(root, files) {
  const errors = [];
  const list = files || await listFilesRaw(root);
  const exists = rel => fs.pathExists(path.join(root, ...rel.split('/')));
  for (const rel of list.filter(isAdaptCollectionJson)) {
    let data;
    try { data = JSON.parse(await fs.readFile(path.join(root, ...rel.split('/')), 'utf8')); } catch (e) {
      errors.push({ message: `Invalid JSON: ${rel} (${e.message})`, file: rel, ownerId: '' });
      continue;
    }
    for (const [ref, ownerId] of collectJsonAssetRefOwners(data)) {
      const clean = decodePath(ref.split(/[?#]/)[0]);
      const resolved = path.posix.normalize(clean);
      if (resolved.startsWith('..')) { errors.push({ message: `Asset reference escapes the package: ${ref} (${rel})`, file: rel, ownerId }); continue; }
      if (!(await exists(resolved))) errors.push({ message: `Asset referenced in ${rel} does not exist: ${ref}`, file: rel, ownerId });
    }
  }
  return errors;
}

/**
 * @param {string} root package folder
 * @param {object} [opts]
 * @param {Set<string>|string[]} [opts.allowedUrls] remote URLs that are allowed to remain (those in the report)
 * @param {object} [opts.limits]
 * @returns {Promise<{errors:string[], warnings:string[]}>}
 */
async function validatePwaPackage(root, opts = {}) {
  const errors = [];
  const warnings = [];
  const limits = Object.assign({}, DEFAULT_LIMITS, opts.limits);
  const allowed = new Set(opts.allowedUrls || []);
  const exists = rel => fs.pathExists(path.join(root, ...rel.split('/')));

  // ---- manifest
  let manifest = null;
  try {
    manifest = JSON.parse(await fs.readFile(path.join(root, 'manifest.webmanifest'), 'utf8'));
  } catch (e) {
    errors.push(`manifest.webmanifest is missing or not valid JSON (${e.message})`);
  }
  if (manifest) {
    REQUIRED_MANIFEST.forEach(k => {
      if (manifest[k] === undefined || manifest[k] === '' || (Array.isArray(manifest[k]) && !manifest[k].length)) {
        errors.push(`manifest.webmanifest is missing required field "${k}"`);
      }
    });
    for (const icon of Array.isArray(manifest.icons) ? manifest.icons : []) {
      if (!icon || typeof icon.src !== 'string' || !(await exists(icon.src))) {
        errors.push(`manifest icon does not exist: ${icon && icon.src}`);
        continue;
      }
      const head = (await fs.readFile(path.join(root, ...icon.src.split('/')))).slice(0, 8);
      if (icon.type === 'image/png' && !head.equals(PNG_SIGNATURE)) errors.push(`manifest icon is not a valid PNG: ${icon.src}`);
    }
    if (manifest.start_url && !/^\.\/index\.html/.test(manifest.start_url)) warnings.push(`manifest start_url is ${manifest.start_url}, expected ./index.html`);
  }

  // ---- service worker
  let swText = null;
  try {
    swText = await fs.readFile(path.join(root, 'sw.js'), 'utf8');
    new vm.Script(swText, { filename: 'sw.js' }); // eslint-disable-line no-new
  } catch (e) {
    errors.push(swText === null ? `sw.js is missing (${e.message})` : `sw.js has a syntax error: ${e.message}`);
    swText = swText && null;
  }

  const files = await listFilesRaw(root);
  if (swText) {
    const m = /const PRECACHE = (\[.*\]);/.exec(swText);
    let precache = null;
    try { precache = JSON.parse(m && m[1]); } catch (e) { errors.push('sw.js PRECACHE list could not be parsed'); }
    if (precache) {
      const set = new Set(precache.map(decodePath));
      for (const entry of precache) {
        if (decodePath(entry).split('/').some(s => s.startsWith('.'))) errors.push(`Precache entry is a dotfile (hosts may deny it): ${decodePath(entry)}`);
        if (!(await exists(decodePath(entry)))) errors.push(`Precache entry does not exist in the package: ${decodePath(entry)}`);
      }
      files.filter(f => !NON_PRECACHED.has(f) && !f.split('/').some(s => s.startsWith('.')) && !set.has(f)).forEach(f => errors.push(`Package file is not precached: ${f}`));
      if (precache.length > limits.maxPrecacheFiles) warnings.push(`Precache lists ${precache.length} files (more than ${limits.maxPrecacheFiles}); first install may be slow.`);
    }
  }

  // ---- index.html wiring
  try {
    const html = await fs.readFile(path.join(root, 'index.html'), 'utf8');
    if (!/<link[^>]+rel=["']manifest["'][^>]*manifest\.webmanifest/i.test(html)) errors.push('index.html does not reference manifest.webmanifest');
    if (!/serviceWorker/.test(html) || !/register\(\s*['"]sw\.js['"]/.test(html)) errors.push('index.html does not register sw.js');
  } catch (e) {
    errors.push(`index.html is missing (${e.message})`);
  }

  // ---- leftover absolute references (anything not reported is an error)
  const analysis = await analyzeBuild(root);
  const seen = new Set();
  const flag = (url, where) => {
    if (allowed.has(url) || seen.has(url + where)) return;
    seen.add(url + where);
    errors.push(`Remote reference left in package and not reported: ${url} (${where})`);
  };
  analysis.refs.filter(r => r.sourceType !== 'js').forEach(r => flag(r.url, foundInLabel(r)));
  for (const rel of files.filter(f => f.startsWith('offline-assets/') && f.endsWith('.css'))) {
    scanCss(await fs.readFile(path.join(root, ...rel.split('/')), 'utf8'), { file: rel }).forEach(r => flag(r.url, rel));
  }

  // ---- assets referenced by course JSON exist
  const assetFindings = await scanCourseAssets(root, files);
  errors.push(...assetFindings.map(f => f.message));

  // ---- size warnings
  let total = 0;
  for (const rel of files) {
    const size = (await fs.stat(path.join(root, ...rel.split('/')))).size;
    total += size;
    if (size > limits.maxFileBytes) warnings.push(`Large file (${Math.round(size / 1048576)} MB) will be precached: ${rel}`);
  }
  if (total > limits.maxTotalBytes) warnings.push(`Package is ${Math.round(total / 1048576)} MB; devices may refuse to cache this much data.`);

  return { errors, warnings, assetFindings, totalBytes: total, fileCount: files.length };
}

module.exports = { validatePwaPackage, validateCourseAssets, scanCourseAssets, collectJsonAssetRefOwners, isAdaptCollectionJson, collectJsonAssetRefs, RESOURCE_KEY, isLocalCandidate, DEFAULT_LIMITS, getExt };
