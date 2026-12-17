// Static analysis of a published Adapt build folder: finds every remote (http/https or
// protocol-relative) reference in HTML, CSS and course JSON (including HTML embedded in JSON
// strings) and detects runtime services in JavaScript (detect-only, JS is never rewritten).
const fs = require('fs-extra');
const path = require('path');
const async = require('async');
const { Parser } = require('htmlparser2');

const { classifyUrl, classifyScript } = require('./classifier');
const { parseUrl, isRemoteUrl, getExt, isDownloadableExt, isAmbiguousExt, findUrlTokens, extractCssUrls } = require('./urlUtils');

const MAX_CSS_DEPTH = 2;
const MAX_JS_BYTES = 8 * 1024 * 1024;
const SKIP_DIRS = new Set(['node_modules', 'offline-assets', '.git']);
const ASSET_KINDS = new Set(['img', 'media', 'style', 'icon', 'css-url', 'css-import']);

function toRemote(raw, baseUrl) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith('#')) return null; // same-document reference
  // Relative references inside a LOCAL file point at files inside the package -> ignore.
  if (!baseUrl && !isRemoteUrl(trimmed.replace(/&amp;/g, '&'))) return null;
  return parseUrl(trimmed, baseUrl);
}

function candidate(raw, kind, ctx, location) {
  const p = toRemote(raw, ctx.baseUrl);
  if (!p) return null;
  return { url: p.url, fragment: p.fragment, raw, kind, foundIn: ctx.file, location: location || '' };
}

/** CSS text -> candidate refs (url() and @import). */
function scanCss(text, ctx = {}) {
  const out = [];
  for (const item of extractCssUrls(text)) {
    const c = candidate(item.raw, item.isImport ? 'css-import' : 'css-url', ctx, ctx.location);
    if (c) out.push(c);
  }
  return out;
}

/** HTML text -> { refs, scriptTexts } */
function scanHtml(html, ctx = {}) {
  const refs = [];
  const scriptTexts = [];
  let inStyle = false;
  let inScript = false;
  let styleBuf = '';
  let scriptBuf = '';
  const loc = ctx.location;
  const add = (raw, kind) => { const c = candidate(raw, kind, ctx, loc); if (c) refs.push(c); };
  const addSrcset = (value, kind) => {
    String(value || '').split(',').forEach(part => {
      const u = part.trim().split(/\s+/)[0];
      if (u) add(u, kind);
    });
  };

  const parser = new Parser({
    onopentag(name, a) {
      if (a.style) scanCss(a.style, ctx).forEach(r => refs.push(r));
      switch (name) {
        case 'img': add(a.src, 'img'); addSrcset(a.srcset, 'img'); break;
        case 'source': add(a.src, 'media'); addSrcset(a.srcset, 'img'); break;
        case 'video': add(a.src, 'media'); add(a.poster, 'img'); break;
        case 'audio': case 'track': add(a.src, 'media'); break;
        case 'input': if ((a.type || '').toLowerCase() === 'image') add(a.src, 'img'); break;
        case 'link': {
          const rel = (a.rel || '').toLowerCase();
          if (/\bstylesheet\b/.test(rel)) add(a.href, 'style');
          else if (/\bicon\b|apple-touch-icon/.test(rel)) add(a.href, 'icon');
          else if (/\bpreload\b/.test(rel)) {
            const as = (a.as || '').toLowerCase();
            if (as === 'script') add(a.href, 'script');
            else if (as === 'style') add(a.href, 'style');
            else if (as === 'image' || as === 'font') add(a.href, 'img');
          }
          break;
        }
        case 'script': add(a.src, 'script'); inScript = !a.src; break;
        case 'style': inStyle = true; break;
        case 'iframe': case 'frame': case 'embed': add(a.src, 'frame'); break;
        case 'object': add(a.data, 'frame'); break;
        case 'a': case 'area': add(a.href, 'link'); break;
        default: break;
      }
    },
    ontext(text) {
      if (inStyle) styleBuf += text;
      else if (inScript) scriptBuf += text;
    },
    onclosetag(name) {
      if (name === 'style') {
        scanCss(styleBuf, ctx).forEach(r => refs.push(r));
        inStyle = false;
        styleBuf = '';
      } else if (name === 'script') {
        if (scriptBuf.trim()) scriptTexts.push(scriptBuf);
        inScript = false;
        scriptBuf = '';
      }
    }
  }, { decodeEntities: true });
  parser.write(String(html));
  parser.end();
  return { refs, scriptTexts };
}

/** Parsed JSON value -> candidate refs (whole-string URLs + HTML/CSS embedded in strings). */
function scanJsonValue(value, ctx = {}) {
  const out = [];
  const walk = (v, loc) => {
    if (typeof v === 'string') {
      const s = v.trim();
      if (/^(https?:)?\/\/\S+$/i.test(s)) {
        const c = candidate(s, 'json-string', ctx, loc);
        if (c) out.push(c);
      } else if (s.includes('<') && s.includes('>')) {
        scanHtml(s, { ...ctx, location: loc }).refs.forEach(r => out.push(r));
      } else if (s.includes('url(')) {
        scanCss(s, { ...ctx, location: loc }).forEach(r => out.push(r));
      }
    } else if (Array.isArray(v)) {
      v.forEach((item, i) => {
        const id = item && typeof item === 'object' && item._id ? `_id=${item._id}` : i;
        walk(item, `${loc}[${id}]`);
      });
    } else if (v && typeof v === 'object') {
      Object.keys(v).forEach(k => walk(v[k], loc ? `${loc}.${k}` : k));
    }
  };
  walk(value, '');
  return out;
}

/** Detect-only JavaScript scan. Only runtime-service / embed hits are reported. */
function scanJs(text, ctx = {}) {
  const refs = [];
  const signals = classifyScript(text).map(s => ({ ...s, foundIn: ctx.file, url: '' }));
  const seen = new Set();
  for (const t of findUrlTokens(text)) {
    const p = parseUrl(t.raw);
    if (!p || seen.has(p.url)) continue;
    seen.add(p.url);
    if (classifyUrl(p.url)) {
      refs.push({ url: p.url, fragment: p.fragment, raw: t.raw, kind: 'js', foundIn: ctx.file, location: '' });
      if (refs.length >= 25) break;
    }
  }
  return { refs, signals };
}

/**
 * Decide what to do with a candidate ref.
 * @returns {{action: 'download'|'report', isCss: boolean, report?: object}}
 */
function decide(ref) {
  const cls = classifyUrl(ref.url);
  if (cls) return { action: 'report', isCss: false, report: cls };
  if (ref.kind === 'script') {
    return {
      action: 'report', isCss: false,
      report: {
        category: 'external-script', service: '', impact: 'medium',
        reason: 'External JavaScript is detect-only and is not downloaded or rewritten.',
        suggestion: 'Bundle the script into the course build or accept that it is unavailable offline.'
      }
    };
  }
  if (ref.kind === 'frame') {
    return {
      action: 'report', isCss: false,
      report: {
        category: 'external-frame', service: '', impact: 'high',
        reason: 'Embedded external page (iframe/embed) cannot be stored offline.',
        suggestion: 'Replace with local content or accept that it is unavailable offline.'
      }
    };
  }
  const ext = getExt(ref.url);
  const isCss = ref.kind === 'style' || ref.kind === 'css-import' || ext === 'css';
  if (ASSET_KINDS.has(ref.kind) || isDownloadableExt(ext)) return { action: 'download', isCss };
  // A bare URL that is a whole value in course JSON (e.g. _graphic.src) is almost always an asset, but
  // CDNs such as Brandfolder use extensions like ".auto". Probe it: the downloader accepts it by
  // Content-Type and refuses HTML, which then shows up as a low-impact report entry.
  if (ref.kind === 'json-string' && isAmbiguousExt(ext)) return { action: 'download', isCss: false, probe: true };
  return {
    action: 'report', isCss: false,
    report: {
      category: 'external-link', service: '', impact: 'low',
      reason: 'External URL that is not a downloadable asset type.',
      suggestion: 'Link opens only while online.'
    }
  };
}

async function listFiles(root) {
  const out = [];
  async function walk(dir) {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) await walk(path.join(dir, entry.name));
      } else if (entry.isFile()) {
        out.push(path.relative(root, path.join(dir, entry.name)).split(path.sep).join('/'));
      }
    }
  }
  await walk(root);
  return out.sort();
}

/**
 * @param {string} root build/package folder (read only)
 * @param {object} [opts]
 * @param {(url:string)=>Promise<{outcome:string, text?:string, finalUrl?:string, reason?:string}>} [opts.fetchCss]
 *        resolves remote CSS text so url()/@import inside it can be analysed (depth <= maxCssDepth)
 * @param {number} [opts.maxCssDepth]
 * @param {(msg:string)=>void} [opts.log]
 * @returns {Promise<object>} analysis
 */
async function analyzeBuild(root, opts = {}) {
  const maxCssDepth = opts.maxCssDepth || MAX_CSS_DEPTH;
  const log = opts.log || (() => {});
  const files = await listFiles(root);
  const refs = [];
  const signals = [];
  const warnings = [];
  const cssResults = {};
  const counts = { html: 0, css: 0, json: 0, js: 0 };

  const finish = (c, depth, sourceType) => {
    const d = decide(c);
    const ref = { ...c, ...d, depth, sourceType };
    refs.push(ref);
    return ref;
  };
  const pendingCss = []; // {url, depth}
  const queuedCss = new Set();
  const enqueueCss = (ref, depth) => {
    if (ref.action !== 'download' || !ref.isCss) return;
    if (depth > maxCssDepth) {
      ref.action = 'report';
      ref.report = {
        category: 'css-depth-limit', service: '', impact: 'low',
        reason: `Stylesheet is nested deeper than ${maxCssDepth} levels of CSS imports and is not followed.`,
        suggestion: 'Flatten the stylesheet imports or host the CSS in the course.'
      };
      return;
    }
    if (!queuedCss.has(ref.url)) {
      queuedCss.add(ref.url);
      pendingCss.push({ url: ref.url, depth });
    }
  };

  for (const rel of files) {
    const abs = path.join(root, rel);
    const ext = path.posix.extname(rel).toLowerCase();
    try {
      if (ext === '.html' || ext === '.htm') {
        counts.html++;
        const { refs: found, scriptTexts } = scanHtml(await fs.readFile(abs, 'utf8'), { file: rel });
        found.forEach(c => enqueueCss(finish(c, 1, 'html'), 1));
        scriptTexts.forEach(t => {
          const r = scanJs(t, { file: rel });
          r.refs.forEach(c => finish(c, 1, 'js'));
          signals.push(...r.signals);
        });
      } else if (ext === '.css') {
        counts.css++;
        scanCss(await fs.readFile(abs, 'utf8'), { file: rel }).forEach(c => enqueueCss(finish(c, 1, 'css'), 1));
      } else if (ext === '.json' && rel.startsWith('course/')) {
        counts.json++;
        let data;
        try {
          data = JSON.parse(await fs.readFile(abs, 'utf8'));
        } catch (e) {
          warnings.push(`Could not parse ${rel}: ${e.message}`);
          continue;
        }
        scanJsonValue(data, { file: rel }).forEach(c => enqueueCss(finish(c, 1, 'json'), 1));
      } else if (ext === '.js') {
        counts.js++;
        const stat = await fs.stat(abs);
        if (stat.size > MAX_JS_BYTES) {
          warnings.push(`Skipped JavaScript scan of ${rel} (${stat.size} bytes)`);
          continue;
        }
        const r = scanJs(await fs.readFile(abs, 'utf8'), { file: rel });
        r.refs.forEach(c => finish(c, 1, 'js'));
        signals.push(...r.signals);
      }
    } catch (e) {
      warnings.push(`Could not analyse ${rel}: ${e.message}`);
    }
  }

  // Recurse into remote CSS (depth <= maxCssDepth), level by level.
  if (typeof opts.fetchCss === 'function') {
    while (pendingCss.length) {
      const batch = pendingCss.splice(0, pendingCss.length);
      await new Promise((resolve) => {
        async.eachLimit(batch, 4, async (item) => {
          let res;
          try { res = await opts.fetchCss(item.url); } catch (e) { res = { outcome: 'error', reason: e.message }; }
          cssResults[item.url] = { outcome: res.outcome, reason: res.reason || '' };
          if (res.outcome !== 'ok' || typeof res.text !== 'string') return;
          log(`Scanning remote CSS (depth ${item.depth}): ${item.url}`);
          scanCss(res.text, { file: item.url, baseUrl: res.finalUrl || item.url })
            .forEach(c => enqueueCss(finish(c, item.depth + 1, 'remote-css'), item.depth + 1));
        }, () => resolve());
      });
    }
  }

  return { refs, signals, warnings, cssResults, counts, files };
}

module.exports = { analyzeBuild, scanHtml, scanCss, scanJsonValue, scanJs, decide, listFiles, MAX_CSS_DEPTH };
