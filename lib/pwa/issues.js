// Friendly, located issues for the PWA readiness check (report.issues). Additive: the raw report lists stay as they are,
// and a failure here only means the UI falls back to them - it must never fail an analysis or an export.
//
// Each issue: { severity, code, title, detail, suggestion, location, more, target, url }
//   title      plain-language headline ("Vimeo video can't play offline")
//   detail     the technical text the report already had (shown folded away)
//   suggestion what the author can do
//   location   "Page “Intro” › Block “Welcome” › Component “narrative”" (null when the finding is not in course content)
//   more       how many other places have the same problem
//   target     { pageId, articleId, blockId, componentId } for the editor's "Go to issue" (null when not locatable)
const fs = require('fs-extra');
const path = require('path');

const MAX_ISSUES = 200;
const TYPE_LABEL = { course: 'Course', menu: 'Menu', page: 'Page', article: 'Article', block: 'Block', component: 'Component' };
const COLLECTIONS = [
  ['contentObjects.json', 'contentObject'],
  ['articles.json', 'article'],
  ['blocks.json', 'block'],
  ['components.json', 'component']
];
const SERVICE_NAMES = { youtube: 'YouTube', vimeo: 'Vimeo', brightcove: 'Brightcove', kaltura: 'Kaltura', wistia: 'Wistia', dailymotion: 'Dailymotion' };

const stripHtml = s => String(s || '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const clip = (s, n = 60) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const serviceName = name => SERVICE_NAMES[String(name || '').toLowerCase()] || (name ? String(name).replace(/[-_]/g, ' ').replace(/^./, c => c.toUpperCase()) : '');

async function readJson(file) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch (e) { return null; }
}

/** id -> node for every course/<lang>/ content file; returns { locate(file, location) }. */
async function buildLocationIndex(root) {
  const nodes = new Map();
  let langs = [];
  try {
    langs = (await fs.readdir(path.join(root, 'course'), { withFileTypes: true })).filter(d => d.isDirectory()).map(d => d.name);
  } catch (e) { /* no course folder */ }
  for (const lang of langs) {
    const base = path.join(root, 'course', lang);
    const course = await readJson(path.join(base, 'course.json'));
    if (course && course._id) {
      nodes.set(String(course._id), { type: 'course', title: stripHtml(course.displayTitle || course.title), parentId: null, component: '' });
    }
    for (const [file, collection] of COLLECTIONS) {
      const list = await readJson(path.join(base, file));
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        if (!item || !item._id) continue;
        const type = collection === 'contentObject' ? (item._type === 'page' ? 'page' : 'menu') : collection;
        nodes.set(String(item._id), {
          type,
          title: stripHtml(item.displayTitle || item.title),
          parentId: item._parentId ? String(item._parentId) : null,
          component: item._component ? String(item._component) : ''
        });
      }
    }
  }

  const chainOf = (id) => {
    const out = [];
    let node = nodes.get(id);
    for (let guard = 0; node && guard < 12; guard++) {
      out.unshift(node);
      node = node.parentId ? nodes.get(node.parentId) : null;
    }
    return out;
  };
  const describeNode = (node) => {
    const fallback = node.type === 'component' && node.component ? node.component.replace(/^(adapt-contrib-|laerdal-)/, '') : '';
    const name = node.title || fallback;
    return name ? `${TYPE_LABEL[node.type]} “${clip(name)}”` : TYPE_LABEL[node.type];
  };
  const idOf = new Map(); // node -> id (for the target)
  nodes.forEach((node, id) => idOf.set(node, id));

  /** @returns {null|{label:string, target:object|null}} */
  function locateId(id) {
    const chain = chainOf(String(id));
    if (!chain.length) return null;
    const label = chain.filter(n => n.type !== 'course').map(describeNode).join(' › ') || 'Course';
    const pick = type => { const n = chain.find(c => c.type === type); return n ? idOf.get(n) : undefined; };
    const target = pick('page')
      ? { pageId: pick('page'), articleId: pick('article'), blockId: pick('block'), componentId: pick('component') }
      : null;
    return { label, target };
  }

  /** `file` is the package-relative JSON/HTML file, `location` the JSON path the analyzer recorded ("[_id=abc].body"). */
  function locate(file, location) {
    const m = /_id=([^\]]+)\]/.exec(String(location || ''));
    if (m) {
      const found = locateId(m[1]);
      if (found) return found;
    }
    const f = String(file || '').replace(/\\/g, '/');
    if (/^course\/[^/]+\/(config|course)\.json$/.test(f)) return { label: 'Course settings', target: null };
    if (/^course\/[^/]+\//.test(f)) return { label: 'Course content', target: null };
    return f ? { label: `File ${f}`, target: null } : null;
  }

  return { locate, locateId, size: nodes.size };
}

/** "course/en/components.json ([_id=abc].body)" (as written by foundInLabel) -> { file, location }. */
function splitFoundIn(label) {
  const m = /^(.*?)(?: \((.*)\))?$/.exec(String(label || ''));
  return { file: m ? m[1] : String(label || ''), location: m && m[2] ? m[2] : '' };
}

/** The _id of the content item whose JSON contains `needle` (a URL/path) in `file`. */
async function findOwnerId(root, file, needle, cache) {
  if (!cache.has(file)) cache.set(file, await readJson(path.join(root, ...String(file).split('/'))));
  const data = cache.get(file);
  if (!data) return null;
  let found = null;
  (function walk(v, nearestId) {
    if (found) return;
    if (typeof v === 'string') {
      if (v.includes(needle)) found = nearestId;
    } else if (Array.isArray(v)) {
      v.forEach(item => walk(item, nearestId));
    } else if (v && typeof v === 'object') {
      const id = v._id ? String(v._id) : nearestId;
      Object.keys(v).forEach(k => walk(v[k], id));
    }
  })(data, null);
  return found;
}

/* ------------------------------------------------------------------ copy */

const GENERIC_PACKAGE_SUGGESTION = 'Run the check again. If this keeps happening, contact support and share the technical details.';

function describeOffline(item, svc) {
  const reason = item.reason || '';
  const detail = [reason, item.url].filter(Boolean).join(' - ');
  const base = { code: item.category || 'offline', detail, suggestion: item.suggestion || '' };
  switch (item.category) {
    case 'embed': {
      const name = serviceName(svc && svc.name);
      return { ...base, title: name ? `${name} video can't play offline` : 'Embedded content needs internet', suggestion: 'Upload the video to the course assets so it plays offline, or accept that learners need internet for it.' };
    }
    case 'external-frame':
      return { ...base, title: 'An embedded web page needs internet', suggestion: 'Replace it with content stored in the course, or accept that it stays blank offline.' };
    case 'external-script':
      return { ...base, title: 'An external script needs internet', suggestion: 'The course still works offline; this script just won’t run.' };
    case 'external-link':
      return { ...base, title: 'A link opens an external website', suggestion: 'No action needed. Links to other websites need internet.' };
    case 'css-depth-limit':
      return { ...base, title: 'A stylesheet could not be fully saved', suggestion: 'Reduce nested stylesheet imports in the theme or custom CSS.' };
    case 'runtime-service': {
      const name = serviceName(svc && svc.name) || 'A tracking or online service';
      return { ...base, title: `${name} needs internet`, suggestion: 'It is switched off in the offline version. Progress stays on the learner’s device.' };
    }
    case 'not_found': return { ...base, title: 'A linked file can’t be found', suggestion: item.suggestion || 'Fix or remove the broken link.' };
    case 'auth_required': return { ...base, title: 'A linked file needs a sign-in', suggestion: item.suggestion || 'Host the file publicly or add it to the course assets.' };
    case 'too_large': return { ...base, title: 'A file is too large to save offline', suggestion: item.suggestion || 'Use a smaller version of the file.' };
    case 'timeout': return { ...base, title: 'A file took too long to download', suggestion: item.suggestion || 'Run the check again, or host the file in the course assets.' };
    case 'blocked_type': return { ...base, title: 'A link doesn’t point to a file', suggestion: item.suggestion || 'Check that the link goes straight to the file.' };
    case 'ssrf_blocked': return { ...base, title: 'A link isn’t allowed', suggestion: item.suggestion || 'Only public web addresses can be saved offline.' };
    case 'error': return { ...base, title: 'A file could not be downloaded', suggestion: item.suggestion || 'Run the check again.' };
    default: return { ...base, title: 'Some content needs internet', suggestion: item.suggestion || '' };
  }
}

const WARNING_RULES = [
  [/^Could not parse /, 'A course file could not be read', 'Publish the course again and re-run the check.'],
  [/^Could not analyse |^Skipped JavaScript scan/, 'A script was not checked', 'No action needed unless the course uses that script for important content.'],
  [/^manifest start_url/, 'The app start page is unusual', GENERIC_PACKAGE_SUGGESTION],
  [/^Precache lists/, 'The course is very large to save offline', 'Remove unused media, or compress large images and videos, so the first download is faster.'],
  [/^Large file /, 'A large file will be saved offline', 'Compress the file if you can, so the first download is faster.'],
  [/^Package is \d+ MB/, 'The offline package is very large', 'Remove unused media. Some devices refuse to save very large courses.'],
  [/^The uploaded app icon could not be used|^Course logo .* could not be used/, 'The app icon could not be used', 'Upload a square PNG, JPEG or WebP image of at least 192×192 pixels.']
];

async function describeValidatorMessage(severity, message, index, root, cache) {
  const detail = message;
  let m;
  if ((m = /^Asset referenced in (\S+) does not exist: (.+)$/.exec(message))) {
    const id = await findOwnerId(root, m[1], m[2], cache);
    return { code: 'asset-missing', title: 'A file used by the course is missing', detail, suggestion: 'Upload the file again in the course assets, or remove it from the content.', loc: id ? index.locateId(id) : index.locate(m[1], '') };
  }
  if ((m = /^Asset reference escapes the package: (.+) \((.+)\)$/.exec(message))) {
    return { code: 'asset-path', title: 'A file path isn’t allowed', detail, suggestion: 'Use a file from the course assets instead.', loc: index.locate(m[2], '') };
  }
  if ((m = /^Invalid JSON: (\S+)/.exec(message))) {
    return { code: 'invalid-json', title: 'A course file is damaged', detail, suggestion: 'Publish the course again. If this keeps happening, contact support.', loc: index.locate(m[1], '') };
  }
  if ((m = /^Remote reference left in package and not reported: (\S+) \((.+)\)$/.exec(message))) {
    const where = splitFoundIn(m[2]);
    return { code: 'remote-left', title: 'Content still points to the internet', detail, suggestion: 'Run the check again. If it stays, host the file in the course assets.', loc: index.locate(where.file, where.location) };
  }
  if (severity === 'warning') {
    for (const [re, title, suggestion] of WARNING_RULES) {
      if (re.test(message)) return { code: 'warning', title, detail, suggestion, loc: null };
    }
    return { code: 'warning', title: 'Something needs your attention', detail, suggestion: '', loc: null };
  }
  return { code: 'package', title: 'The offline package is incomplete', detail, suggestion: GENERIC_PACKAGE_SUGGESTION, loc: null };
}

/**
 * @param {object} report a built report (validation, notAvailableOffline, runtimeServices)
 * @param {string} root the staged package folder (contains course/<lang>/*.json)
 * @returns {Promise<object[]>} capped list, errors first
 */
async function buildIssues(report, root) {
  const index = await buildLocationIndex(root);
  const cache = new Map();
  const out = [];
  const push = (severity, d, extra) => {
    out.push({
      severity,
      code: d.code,
      title: d.title,
      detail: d.detail || '',
      suggestion: d.suggestion || '',
      location: d.loc ? d.loc.label : null,
      more: (extra && extra.more) || 0,
      target: d.loc && d.loc.target ? d.loc.target : null,
      url: (extra && extra.url) || ''
    });
  };

  for (const message of (report.validation && report.validation.errors) || []) {
    push('error', await describeValidatorMessage('error', String(message), index, root, cache));
  }
  for (const message of (report.validation && report.validation.warnings) || []) {
    push('warning', await describeValidatorMessage('warning', String(message), index, root, cache));
  }

  const serviceByUrl = new Map();
  for (const svc of report.runtimeServices || []) (svc.urls || []).forEach(u => serviceByUrl.set(u, svc));
  for (const item of report.notAvailableOffline || []) {
    const places = Array.isArray(item.foundIn) ? item.foundIn : [];
    const first = places.length ? splitFoundIn(places[0]) : null;
    const d = describeOffline(item, serviceByUrl.get(item.url));
    d.loc = first ? index.locate(first.file, first.location) : null;
    push('warning', d, { more: Math.max(0, places.length - 1), url: item.url });
  }
  return out.slice(0, MAX_ISSUES);
}

module.exports = { buildIssues, buildLocationIndex, splitFoundIn, MAX_ISSUES };
