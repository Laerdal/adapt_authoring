// Rewrites remote URLs that were downloaded into offline-assets/ so they point at the local copy.
//  - JSON strings (incl. HTML embedded in them): resolved against index.html, i.e. package-root relative
//  - HTML files: relative to the HTML file
//  - CSS files: relative to the CSS file (local build CSS and downloaded CSS)
// #fragments are preserved. Every rewrite is logged. JavaScript is never rewritten.
const fs = require('fs-extra');
const path = require('path');

const { findUrlTokens, parseUrl, isRemoteUrl, extractCssUrls } = require('./urlUtils');
const { listFiles } = require('./analyzer');

/**
 * The path maths. `assetPath` is package-root relative (posix, e.g. offline-assets/images/h/ab-x.png).
 * @param {'json'|'html'|'css'} kind
 * @param {string} fromFile package-root relative file that holds the reference
 */
function rewritePath(kind, fromFile, assetPath) {
  if (kind === 'json') return assetPath; // runtime resolves JSON strings against index.html (root)
  const fromDir = path.posix.dirname(fromFile);
  if (fromDir === '.') return assetPath;
  return path.posix.relative(fromDir, assetPath);
}

/**
 * Replace URL tokens inside arbitrary text (HTML file, or string taken from JSON).
 * Bodies of inline <script> elements are left untouched (JavaScript is detect-only).
 */
function rewriteTokens(text, ctx) {
  if (typeof text !== 'string' || !/<script\b/i.test(text)) return rewriteSegment(text, ctx);
  return text.split(/(<script\b[^>]*>[\s\S]*?<\/script\s*>)/gi).map((part, i) => {
    if (i % 2 === 0) return rewriteSegment(part, ctx);
    const m = part.match(/^(<script\b[^>]*>)([\s\S]*?)(<\/script\s*>)$/i);
    return m ? rewriteSegment(m[1], ctx) + m[2] + m[3] : part;
  }).join('');
}

function rewriteSegment(text, { map, kind, fromFile, log, onRewrite }) {
  const tokens = findUrlTokens(text);
  if (!tokens.length) return text;
  let out = '';
  let cursor = 0;
  for (const t of tokens) {
    const parsed = parseUrl(t.raw);
    const local = parsed && map.get(parsed.url);
    if (!local) continue;
    const to = rewritePath(kind, fromFile, local) + parsed.fragment;
    out += text.slice(cursor, t.index) + to;
    cursor = t.index + t.raw.length;
    if (onRewrite) onRewrite(t.raw, to);
    if (log) log(`rewrite ${fromFile}: ${t.raw} -> ${to}`);
  }
  return out + text.slice(cursor);
}

/** True for a relative reference that resolves against the stylesheet's own URL (not #id, data:, absolute, protocol-relative). */
function isRelativeNetworkRef(raw) {
  const v = String(raw).trim();
  if (!v || v.startsWith('#') || v.startsWith('//')) return false;
  return !/^[a-z][a-z0-9+.-]*:/i.test(v);
}

/** Rewrite url()/@import in CSS text. baseUrl resolves relative refs of REMOTE css. */
function rewriteCssText(text, { map, fromFile, baseUrl, log, onRewrite }) {
  const items = extractCssUrls(text);
  let out = text;
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item.raw.trim().startsWith('#')) continue; // same-document reference (e.g. url(#gradient)), never a file
    if (!baseUrl && !isRemoteUrl(item.raw.replace(/&amp;/g, '&'))) continue;
    const parsed = parseUrl(item.raw, baseUrl);
    const local = parsed && map.get(parsed.url);
    if (!local) {
      // A stylesheet that moved into offline-assets/ no longer resolves its relative references against
      // its original location, so pin unmapped ones (failed / depth-limited downloads) to the original URL.
      const absolute = baseUrl && parsed && isRelativeNetworkRef(item.raw) ? parsed.url + parsed.fragment : null;
      if (!absolute) continue;
      out = out.slice(0, item.start) + absolute + out.slice(item.end);
      if (onRewrite) onRewrite(item.raw, absolute);
      if (log) log(`rewrite ${fromFile}: ${item.raw} -> ${absolute} (not available offline)`);
      continue;
    }
    const to = rewritePath('css', fromFile, local) + parsed.fragment;
    out = out.slice(0, item.start) + to + out.slice(item.end);
    if (onRewrite) onRewrite(item.raw, to);
    if (log) log(`rewrite ${fromFile}: ${item.raw} -> ${to}`);
  }
  return out;
}

function rewriteJsonValue(value, ctx) {
  if (typeof value === 'string') return rewriteTokens(value, ctx);
  if (Array.isArray(value)) return value.map(v => rewriteJsonValue(v, ctx));
  if (value && typeof value === 'object') {
    const out = {};
    Object.keys(value).forEach(k => { out[k] = rewriteJsonValue(value[k], ctx); });
    return out;
  }
  return value;
}

/**
 * Rewrite a whole package folder in place.
 * @param {string} root package folder (the staging copy, never the BUILD_FOLDER)
 * @param {object} opts
 * @param {Map<string,string>} opts.map normalised remote URL -> package-relative local path
 * @param {{localPath:string, finalUrl:string}[]} [opts.downloadedCss] downloaded stylesheets to rewrite too
 * @param {(msg:string)=>void} [opts.log]
 * @returns {Promise<{rewrites:{file:string,from:string,to:string}[], filesRewritten:number}>}
 */
async function rewritePackage(root, opts) {
  const { map, log } = opts;
  const rewrites = [];
  let filesRewritten = 0;
  const files = await listFiles(root); // skips offline-assets
  const jobs = files.map(rel => ({ rel, ext: path.posix.extname(rel).toLowerCase() }));

  const record = file => (from, to) => rewrites.push({ file, from, to });

  const handle = async (rel, transform) => {
    const abs = path.join(root, ...rel.split('/'));
    const before = await fs.readFile(abs, 'utf8');
    const after = transform(before);
    if (after !== before) {
      await fs.writeFile(abs, after);
      filesRewritten++;
    }
  };

  for (const { rel, ext } of jobs) {
    if (ext === '.html' || ext === '.htm') {
      await handle(rel, text => rewriteTokens(text, { map, kind: 'html', fromFile: rel, log, onRewrite: record(rel) }));
    } else if (ext === '.css') {
      await handle(rel, text => rewriteCssText(text, { map, fromFile: rel, log, onRewrite: record(rel) }));
    } else if (ext === '.json' && rel.startsWith('course/')) {
      await handle(rel, text => {
        let data;
        try { data = JSON.parse(text); } catch (e) { return text; } // reported by validation
        const before = rewrites.length;
        const ctx = { map, kind: 'json', fromFile: rel, log, onRewrite: record(rel) };
        const rewritten = rewriteJsonValue(data, ctx);
        if (rewrites.length === before) return text;
        const indent = /^\{\s*\n\s+"/.test(text) || /^\[\s*\n\s+/.test(text) ? 2 : 0;
        return JSON.stringify(rewritten, null, indent);
      });
    }
  }

  for (const css of opts.downloadedCss || []) {
    await handle(css.localPath, text => rewriteCssText(text, {
      map, fromFile: css.localPath, baseUrl: css.finalUrl, log, onRewrite: record(css.localPath)
    }));
  }

  return { rewrites, filesRewritten };
}

module.exports = { rewritePath, rewriteTokens, rewriteCssText, rewriteJsonValue, rewritePackage };
