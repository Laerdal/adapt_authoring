/**
 * ADAPT Studio — decoupled live authoring surface (engine side).
 *
 * Serves the framework shell from an existing course build, but intercepts the six
 * data files the runtime requests and assembles them LIVE from MongoDB — no grunt
 * rebuild between edits. Also injects a thin "Studio bridge" into the rendered page
 * so the standalone Studio app (running in a parent frame) can drive selection and
 * in-situ text editing over postMessage.
 *
 *   GET /studio                    → landing: list courses for the tenant
 *   GET /studio/:tenant/:course/*  → shell (static) + live data (intercepted) + bridge
 *
 * The framework's data loader (core/js/data.js) fetches JSON over HTTP via $.getJSON,
 * so it is indifferent to static-file vs live-API origin. We exploit exactly that.
 */
const express = require('express');
const path = require('path');
const util = require('util');
const crypto = require('crypto');
const fsx = require('fs-extra');
const database = require('../../lib/database');
const canvasNode = require('../../lib/canvasNode');

const configuration = require('../../lib/configuration');
const Constants = require('../../lib/outputmanager').Constants;
const helpers = require('../../lib/helpers');
const installHelpers = require('../../lib/installHelpers');
const logger = require('../../lib/logger');
const usermanager = require('../../lib/usermanager');
const permissions = require('../../lib/permissions');
const origin = require('../../');

const server = module.exports = express();
server.set('views', __dirname);
server.set('view engine', 'hbs');

// The Studio surface enforces its own per-course permission gate (see gateIndex/
// gateAsset below), so exempt /studio/* from the global policy checker — same
// posture as /preview (hardcoded in permissions.js) and /new (routes/new/index.js).
// Data is NOT exposed here: all mutations still go through the gated /api/* routes.
permissions.ignoreRoute(/^\/studio\/?.*$/);

/* ================================================================== *
 * Shell-fingerprint cache — the decoupling of *shell prep* from build.
 *
 * The render shell (framework JS/CSS, theme, menu, plugin bundles, index.html)
 * is determined ENTIRELY by { frameworkVersion, theme, menu, enabled component
 * set, enabled extension set } — never by course content. So we fingerprint on
 * exactly that and cache one shell per fingerprint, shared across courses and
 * across all content edits. Content lives in the 6 live JSON files (served from
 * DB) + per-course assets; it never invalidates the shell.
 *
 *   first time a fingerprint is seen  → build once (grunt), snapshot the shell
 *   any later course with same finger → restore from cache (file copy, no grunt)
 *   any content edit                  → nothing here at all (live JSON only)
 *
 * Population is automatic: we listen for the engine's `previewCreated` event
 * (emitted after every successful build) and snapshot the shell — so normal
 * previews warm the Studio cache too. Nothing in publish.js is modified.
 * ================================================================== */

const SHELLS_DIRNAME = 'studio-shells';
const FP_MARKER = '.studio-fp';
// No eviction existed before this - shells accumulated forever, one per
// theme/menu/plugin combination ever previewed (confirmed: 15 shells, 97MB,
// on a single local dev machine after normal testing). Shells are cheap to
// regenerate (one grunt build, then re-cached), so a 30-day age-based sweep
// is a safe, low-stakes bound: worst case is one slower rebuild the next time
// a rarely-used combination is previewed, never data loss.
const LAST_USED_MARKER = '.last-used';
const SHELL_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

function frameworkRoot() {
  return path.join(
    configuration.serverRoot, Constants.Folders.Temp,
    configuration.getConfig('masterTenantID'), Constants.Folders.Framework
  );
}

function courseBuildRoot(tenantId, courseId) {
  return path.join(
    frameworkRoot(), Constants.Folders.AllCourses, tenantId, courseId, Constants.Folders.Build
  );
}

function shellsRootDir() {
  return path.join(frameworkRoot(), SHELLS_DIRNAME);
}

function shellCacheDir(fingerprint) {
  return path.join(shellsRootDir(), fingerprint);
}

// Stamped on every snapshot AND every restore, so "last used" reflects actual
// use (including cache HITS, which only ever read from shellDir) rather than
// just the last time it happened to be rebuilt - a frequently-restored-but-
// rarely-rebuilt shell must not look stale just because writes are rare.
function touchLastUsed(shellDir, cb) {
  fsx.writeFile(path.join(shellDir, LAST_USED_MARKER), new Date().toISOString(), cb);
}

// Stable set of names from either ['a','b'] or [{name:'a'},…] or {a:{…}} shapes.
function sortedNames(value) {
  if (Array.isArray(value)) return value.map(v => (v && v.name) || v).filter(Boolean).sort();
  if (value && typeof value === 'object') return Object.keys(value).sort();
  return [];
}

// AI Tutor's attached-document list (config._extensions._aiTutor._sourceDocuments,
// see adapt-authoring-plugins/plugins/services/ai-tutor/utils/tutorAssets.js) isn't
// otherwise part of the fingerprint - it doesn't change which extensions are
// enabled. Without it here, attaching/changing a document after a shell is
// already cached never invalidates that cache, so plugin.publish() (and the
// 'aitutor:ensureIngested' event it fires) never runs again, and the tutor's
// vector store silently never picks up the new document.
function sortedAiTutorDocRefs(cfg) {
  const aiTutor = cfg._extensions && cfg._extensions._aiTutor;
  const docs = (aiTutor && aiTutor._sourceDocuments) || [];
  return docs
    .map(entry => (entry && typeof entry === 'object' ? entry._document : entry))
    .filter(ref => typeof ref === 'string' && ref.length)
    .sort();
}

// PERF-GUARD:BEGIN studio-fingerprint | ARCHITECT-OWNED: see .github/PERFORMANCE-GUARD.md before changing this block
// Compute the shell fingerprint for a course from its assembled config + framework version.
function computeFingerprint(tenantId, courseId, cb) {
  origin().outputmanager.getOutputPlugin('adapt', (err, plugin) => {
    if (err) return cb(err);
    // PERF (ADAPT-3854) - do NOT use getCourseJSON here. The fingerprint needs only the
    // config (theme/menu/enabled component+extension sets) plus the course doc's style
    // fields, never the content tree. getCourseJSON pulls every contentobject/article/
    // block/component on EVERY ensure (course open and every save) and congests the
    // event loop on DocDB. That was reverted once by accident in 454c138a; a regression
    // test (test/studio.fingerprintPerf.js) now guards it.
    plugin.getCourseFingerprintJSON(tenantId, courseId, (err, raw) => {
      if (err) return cb(err);
      installHelpers.getInstalledFrameworkVersion((err, fwVersion) => {
        if (err) return cb(err);
        const cfg = (raw && raw.config && raw.config[0]) || {};
        // Names alone are not enough: an updated plugin keeps its name, so its VERSION must be part of the
        // key or a shell built from the old plugin is served after the update.
        const pv = (raw && raw.pluginVersions) || {};
        const withVersions = (names, byName) => names.map(n => n + '@' + ((byName && byName[n]) || '?'));
        const key = JSON.stringify({
          fw: fwVersion,
          theme: cfg._theme ? withVersions([cfg._theme], pv.theme)[0] : null,
          menu: cfg._menu ? withVersions([cfg._menu], pv.menu)[0] : null,
          components: withVersions(plugin.enabledPluginNames(cfg._enabledComponents), pv.component),
          extensions: withVersions(plugin.enabledPluginNames(cfg._enabledExtensions), pv.extension),
          aiTutorDocs: sortedAiTutorDocRefs(cfg),
          compiledStyle: plugin.computeCompiledStyleFingerprint(raw)
        });
        cb(null, crypto.createHash('sha1').update(key).digest('hex').slice(0, 16));
      });
    });
  });
}

// PERF-GUARD:END studio-fingerprint
// Everything in the build EXCEPT the per-course `course/` folder is the shell.
function isCoursePayload(buildRoot, srcPath) {
  const courseDir = path.join(buildRoot, Constants.Folders.Course);
  return srcPath === courseDir || srcPath.startsWith(courseDir + path.sep);
}

// Snapshot a freshly-built shell into the fingerprint cache (course payload excluded).
function snapshotShell(buildRoot, fingerprint, cb) {
  const dest = shellCacheDir(fingerprint);
  fsx.emptyDir(dest, err => {
    if (err) return cb(err);
    fsx.copy(buildRoot, dest, { filter: (src) => !isCoursePayload(buildRoot, src) }, err2 => {
      if (err2) return cb(err2);
      touchLastUsed(dest, cb);
    });
  });
}

// Restore a cached shell into a course build folder, preserving its `course/` payload (assets).
function restoreShell(fingerprint, buildRoot, cb) {
  fsx.copy(shellCacheDir(fingerprint), buildRoot, { overwrite: true }, err => {
    if (err) return cb(err);
    touchLastUsed(shellCacheDir(fingerprint), () => {});
    fsx.writeFile(path.join(buildRoot, FP_MARKER), fingerprint, cb);
  });
}

// Best-effort, once-per-boot sweep - never allowed to throw or delay startup.
// A shell with no marker yet (every shell that existed before this feature
// shipped) is stamped as just-used rather than deleted, so upgrading to this
// code doesn't immediately wipe out a cache that was actually fine.
function pruneStaleShells() {
  const root = shellsRootDir();
  fsx.readdir(root, (err, entries) => {
    if (err) return; // no shells directory yet - nothing to prune
    entries.forEach(name => {
      const dir = path.join(root, name);
      const markerPath = path.join(dir, LAST_USED_MARKER);
      fsx.stat(dir, (err2, stat) => {
        if (err2 || !stat.isDirectory()) return;
        fsx.stat(markerPath, (err3, markerStat) => {
          if (err3) return touchLastUsed(dir, () => {}); // pre-existing shell, no marker yet
          const ageMs = Date.now() - markerStat.mtimeMs;
          if (ageMs <= SHELL_MAX_AGE_MS) return;
          fsx.remove(dir, err4 => {
            if (err4) return logger.log('warn', `Studio: failed to prune stale shell ${name}: ${err4.message}`);
            logger.log('info', `Studio: pruned stale shell ${name} (unused for ${Math.round(ageMs / 86400000)} days)`);
          });
        });
      });
    });
  });
}

// Run the sweep once, a few seconds after this module loads (not blocking
// startup). NOT hung off the app's own 'serverStarted' event: routes/* files
// are require()'d BY a 'serverStarted' listener (lib/router.js), so by the
// time this line runs that event has already fired - registering another
// listener for it here would silently never fire (confirmed the hard way).
// This file only ever loads once per process, so a plain one-shot timer here
// is equivalent to "once per boot" without depending on event timing.
setTimeout(pruneStaleShells, 5000);

// On any successful build, warm the cache for that course's fingerprint.
(function registerPreviewListener() {
  const app = origin();
  if (!app || typeof app.on !== 'function') return;
  app.on('previewCreated', (tenantId, courseId /*, outputFolder */) => {
    // Wrap in try/catch: this listener runs synchronously from the grunt
    // exec-exit handler in publish.js, so any thrown error bubbles up through
    // `app.emit` → node's uncaughtException handler and crashes the response
    // (surfacing as a 500 to the client even though the build itself succeeded).
    // Cache warming is best-effort; a failure here must never break preview.
    try {
      const buildRoot = courseBuildRoot(String(tenantId), String(courseId));
      computeFingerprint(String(tenantId), String(courseId), (err, fp) => {
        if (err) return logger.log('warn', `Studio: fingerprint failed for ${courseId}: ${err.message}`);
        snapshotShell(buildRoot, fp, (err2) => {
          if (err2) return logger.log('warn', `Studio: shell snapshot failed for ${courseId}: ${err2.message}`);
          fsx.writeFile(path.join(buildRoot, FP_MARKER), fp, () => {});
          logger.log('info', `Studio: cached shell ${fp} for course ${courseId}`);
        });
      });
    } catch (e) {
      logger.log('warn', `Studio: previewCreated handler error for ${courseId}: ${e && e.message}`);
    }
  });
})();

// The six files the Adapt runtime requests, mapped to the assembled-JSON collection
// keys produced by OutputPlugin.getCourseJSON + sanitizeCourseJSON.
const DATA_FILES = {
  'config.json': 'config',
  'course.json': 'course',
  'contentObjects.json': 'contentobject',
  'articles.json': 'article',
  'blocks.json': 'block',
  'components.json': 'component'
};

function requestedCourseAssetFilename(file) {
  const normalized = String(file || '').replace(/\\/g, '/');
  const match = normalized.match(/(?:^|\/)course(?:\/[^/]+)?\/assets\/([^/?#]+)$/i);
  return match ? match[1] : null;
}

function findCourseAssetId(courseId, filename, cb) {
  database.getDatabase((err, db) => {
    if (err) return cb(err);
    db.retrieve(
      'courseasset',
      {
        _courseId: courseId,
        _fieldName: filename,
        _assetId: { $exists: true, $ne: '' }
      },
      { operators: { sort: { _dateCreated: -1 }, limit: 1 } },
      (retrieveErr, docs) => {
        if (retrieveErr) return cb(retrieveErr);
        const assetId = Array.isArray(docs) && docs[0] && docs[0]._assetId ? docs[0]._assetId : null;
        cb(null, assetId);
      }
    );
  });
}

/* ------------------------------------------------------------------ *
 * Live-JSON assembly cache. The framework requests all six data files in a
 * burst on every page open; assembling+sanitizing the whole course once per
 * file meant SIX full getCourseJSON reads per open. Assemble ONCE and share it:
 *   - in-flight de-duplication collapses the concurrent six requests into a
 *     single DB assembly (they await the same in-progress result);
 *   - a short TTL covers slightly-staggered requests without going stale —
 *     content edits reload the surface, which re-assembles after the TTL.
 * ------------------------------------------------------------------ */
// Was a 3-second blind TTL - every course view/edit re-assembled the whole
// course from Mongo at least every 3s regardless of whether anything actually
// changed, which is what made Studio/preview noticeably heavier than the
// classic UI's build-once-and-reuse preview. Freshness is now primarily
// guaranteed by invalidateLiveCache() below, fired on every write that goes
// through contentmanager's create/update/destroy hooks. That's NOT every
// write, though - plugins/content/course/index.js's referenceId() (used by
// course duplication) writes straight to the collections and only fires the
// hooks manually as a follow-up step; any other write path that bypasses
// contentmanager the same way would miss invalidation entirely. Kept short
// (not the old 3s, but nowhere near 10 minutes) as a safety net against a
// bypass like that, not as the mechanism staleness normally relies on.
const LIVE_TTL_MS = 30 * 1000;
const liveCache = new Map();     // key -> { at, data }
const liveInflight = new Map();  // key -> [callback]

// A create/update/destroy result's shape varies enough across content types
// (and destroy in particular doesn't reliably hand back _courseId) that
// targeting just the affected course's cache key risks silently missing an
// invalidation. Clearing the whole (small, in-memory) cache on any relevant
// write can never leave a stale entry behind, and costs nothing beyond a
// Map#clear() - no DB call, no dependency on the classic UI's own build/cache
// mechanism, just the same "don't serve content older than the last save"
// guarantee implemented independently for this live-JSON path.
function invalidateLiveCache(data, cb) {
  liveCache.clear();
  cb(null, data);
}

['course', 'config', 'contentobject', 'article', 'block', 'component'].forEach(function (type) {
  ['create', 'update', 'destroy'].forEach(function (action) {
    origin().contentmanager.addContentHook(action, type, { when: 'post' }, invalidateLiveCache);
  });
});

// Menu / theme / theme-preset apply and config changes write the DB DIRECTLY (bypassing the content hooks above) and
// then announce 'rebuildCourse'. Drop the cached live JSON on that event too, so no reader - not only the paths that
// go through ensure / the index page - can be served the pre-change config for up to LIVE_TTL_MS.
(function registerRebuildInvalidation() {
  const app = origin();
  if (app && typeof app.on === 'function') app.on('rebuildCourse', function () { liveCache.clear(); });
})();

function getSanitizedCourse(tenantId, courseId, cb, assembledCourse) {
  const key = tenantId + ':' + courseId;
  const hit = liveCache.get(key);
  if (hit && (Date.now() - hit.at) < LIVE_TTL_MS) return cb(null, hit.data);
  if (liveInflight.has(key)) { liveInflight.get(key).push(cb); return; }
  liveInflight.set(key, [cb]);
  const assemblyStart = Date.now();
  const settle = function (err, data) {
    const waiters = liveInflight.get(key) || [];
    liveInflight.delete(key);
    if (!err && data) {
      liveCache.set(key, { at: Date.now(), data: data });
      logger.log('info', `Studio: live course JSON assembled for ${courseId} in ${Date.now() - assemblyStart}ms`);
    }
    waiters.forEach(function (fn) { fn(err, data); });
  };
  origin().outputmanager.getOutputPlugin('adapt', function (err, plugin) {
    if (err) return settle(err);
    const sanitize = function (raw) {
      plugin.sanitizeCourseJSON(Constants.Modes.Preview, raw, function (err, sanitized) {
        if (err) return settle(err);
        settle(null, sanitized);
      });
    };
    if (assembledCourse) return sanitize(assembledCourse);
    plugin.getCourseJSON(tenantId, courseId, function (err, raw) {
      if (err) return settle(err);
      sanitize(raw);
    });
  });
}

function StudioPermissionError(message, httpCode) {
  this.message = message || 'Permission denied';
  this.http_code = httpCode || 401;
}
util.inherits(StudioPermissionError, Error);

/* ------------------------------------------------------------------ *
 * Landing page — pick a course to open in Studio.
 * ------------------------------------------------------------------ */
server.get('/studio', (req, res, next) => {
  const user = usermanager.getCurrentUser();
  if (!user) return next(new StudioPermissionError());
  const tenantId = user.tenant._id.toString();

  origin().contentmanager.getContentPlugin('course', (err, plugin) => {
    if (err) return next(err);
    plugin.retrieve({ _tenantId: tenantId }, {}, (err, courses) => {
      if (err) return next(err);
      res.set('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.send(renderLanding(tenantId, courses || []));
    });
  });
});

// PERF-GUARD:BEGIN studio-ensure | ARCHITECT-OWNED: see .github/PERFORMANCE-GUARD.md before changing this block
/* ------------------------------------------------------------------ *
 * Ensure-shell — make a render shell matching the course's CURRENT config
 * (theme/menu/extensions) available, WITHOUT touching the preview lifecycle.
 *
 *   marker matches fingerprint   → nothing to do (already materialised)
 *   shell cached for fingerprint → restore by file copy (no grunt)
 *   otherwise                    → build once via the shared compiler, cache it
 *
 * Registered before the greedy '/studio/:tenant/:course/*' route. Returns
 * { built, cached, fingerprint }.
 *
 * POST (not GET): this endpoint has side effects — a cache MISS triggers a grunt
 * shell build (plugin.publish with force). POST prevents accidental triggering by
 * prefetchers/crawlers and matches the verb used for other mutating/expensive
 * operations. Auth is unchanged (session + per-course permission gate below).
 * ------------------------------------------------------------------ */
server.post('/studio/ensure/:tenant/:course', (req, res, next) => {
  const tenantId = req.params.tenant;
  const courseId = req.params.course;
  const user = usermanager.getCurrentUser();
  const masterTenantId = configuration.getConfig('masterTenantID');
  const force = String(req.query.force || '') === 'true';

  if (!user) return next(new StudioPermissionError());
  if (tenantId !== user.tenant._id.toString() && tenantId !== masterTenantId) return next(new StudioPermissionError());

  helpers.hasCoursePermission('*', user._id, tenantId, { _id: courseId }, (error, hasPermission) => {
    if (error || !hasPermission) return next(new StudioPermissionError());

    // FRESHNESS: ensure is the sync point before a canvas load, so it ALWAYS drops this course's live cache.
    // invalidateLiveCache() only covers writes that go through the content hooks; menu/theme apply and extension
    // toggles update the config straight in the DB, and a cached config.json was served stale for up to 30 s
    // (found by the dev e2e: a config change was not reflected after ensure). Dropping the cache does NOT assemble
    // anything - the course is assembled once, by the first JSON request, and shared by the six file requests.
    liveCache.delete(tenantId + ':' + courseId);
    const ensureStart = Date.now();
    const respond = (payload) => {
      logger.log('info', `Studio: ensure ${courseId} ${payload.built ? 'BUILT' : 'cached'} in ${Date.now() - ensureStart}ms`);
      res.json(payload);
    };
    computeFingerprint(tenantId, courseId, (err, fp) => {
      if (err) return next(err);
      const buildRoot = courseBuildRoot(tenantId, courseId);
      const indexPath = path.join(buildRoot, Constants.Filenames.Main);
      // The shell is ready; the canvas's own 6 JSON requests assemble (and dedupe) the
      // live course on demand, so ensure no longer pre-assembles it a second time.
      const sendCachedShell = () => respond({ success: true, built: false, cached: true, fingerprint: fp });

      fsx.readFile(path.join(buildRoot, FP_MARKER), 'utf8', (_e, marker) => {
        const rebuildRequired = force || fsx.existsSync(path.join(buildRoot, Constants.Filenames.Rebuild));
        // 1) Already materialised for this fingerprint.
        if (!rebuildRequired && marker === fp && fsx.existsSync(indexPath)) {
          return sendCachedShell();
        }
        // 2) A shell is cached for this fingerprint → restore it, no grunt. This must NOT require the course
        // to have a build folder already: a brand-new or duplicated course never has one, so requiring it
        // forced a full grunt build (~13 s on dev) for every new course even though an identical shell was
        // cached. The Studio canvas needs no per-course payload from disk - the course JSON is served live
        // and assets are streamed on demand (serveLiveCourseAsset) - and the copy creates the folder.
        if (!rebuildRequired && fsx.existsSync(path.join(shellCacheDir(fp), Constants.Filenames.Main))) {
          return restoreShell(fp, buildRoot, (rErr) => {
            if (rErr) return next(rErr);
            // The shell carries the SOURCE course's classic content hash. Drop it so the classic preview
            // cache gate (publish.js) can never serve this shell-only folder as a complete build of its own.
            try { fsx.removeSync(path.join(buildRoot, '.build-hash')); } catch (_) { /* best effort */ }
            logger.log('info', `Studio: restored cached shell ${fp} for course ${courseId} (no build)`);
            sendCachedShell();
          });
        }
        // 3) Miss → build once with the shared grunt compiler (NOT the preview route).
        origin().outputmanager.getOutputPlugin('adapt', (pErr, plugin) => {
          if (pErr) return next(pErr);
          plugin.publish(courseId, Constants.Modes.Preview, { query: { force: 'true' } }, {}, (bErr) => {
            if (bErr) return res.json({ success: false, message: bErr.message || String(bErr) });
            // previewCreated has snapshotted the cache; mark this build folder too.
            fsx.writeFile(path.join(buildRoot, FP_MARKER), fp, () => {});
            respond({ success: true, built: true, cached: false, fingerprint: fp });
          });
        });
      });
    });
  });
});

// PERF-GUARD:END studio-ensure
// PERF-GUARD:BEGIN studio-nodes | ARCHITECT-OWNED: see .github/PERFORMANCE-GUARD.md before changing this block
/* ------------------------------------------------------------------ *
 * Canvas nodes — FRESH, canvas-shaped JSON for specific nodes (model-first canvas).
 *
 *   GET /studio/:tenant/:course/nodes?ids=<id>,<id>,…   (1..MAX_NODE_IDS ids)
 *
 * After a save the editor fetches just the nodes it changed and applies them to the live
 * framework models in place, instead of reloading the whole canvas. Freshness contract
 * (docs/studio-model-first-canvas-design.md): this reads the DB directly and NEVER uses the
 * live-JSON cache, so what comes back is exactly what the preceding write stored. Only nodes
 * of THIS course are returned (ids of other courses are silently absent). The per-document
 * transform is lib/canvasNode.js - the same code sanitizeCourseJSON uses.
 * Registered before the greedy '/studio/:tenant/:course/*' route.
 * ------------------------------------------------------------------ */
const MAX_NODE_IDS = 100;
const HEX24 = /^[0-9a-f]{24}$/i;

server.get('/studio/:tenant/:course/nodes', (req, res, next) => {
  const tenantId = req.params.tenant;
  const courseId = req.params.course;
  const user = usermanager.getCurrentUser();
  const masterTenantId = configuration.getConfig('masterTenantID');

  // Real statuses for an API caller (StudioPermissionError would surface as a 500 here).
  if (!user) return res.status(401).json({ success: false, message: 'Not authenticated' });
  if (tenantId !== user.tenant._id.toString() && tenantId !== masterTenantId) {
    return res.status(403).json({ success: false, message: 'Permission denied' });
  }

  const ids = [...new Set(String(req.query.ids || '').split(',').filter(Boolean))];
  if (!HEX24.test(courseId) || !ids.length || ids.length > MAX_NODE_IDS || !ids.every(id => HEX24.test(id))) {
    return res.status(400).json({ success: false, message: `ids: 1 to ${MAX_NODE_IDS} comma-separated 24-character hex ids required` });
  }

  helpers.hasCoursePermission('*', user._id, tenantId, { _id: courseId }, (error, hasPermission) => {
    if (error || !hasPermission) return res.status(403).json({ success: false, message: 'Permission denied' });
    origin().outputmanager.getOutputPlugin('adapt', (pluginError, plugin) => {
      if (pluginError) return next(pluginError);
      // Same retrieve -> exportResults -> flatten -> canvasNode pipeline as the live JSON (lib/outputmanager.js).
      plugin.getCourseNodesJSON(tenantId, courseId, ids, (readError, result) => {
        if (readError) return next(readError);
        res.set('Cache-Control', 'no-cache, no-store, must-revalidate');
        res.type('application/json').send(canvasNode.rewriteAssetPaths(JSON.stringify({ success: true, nodes: result.nodes }), result.lang));
      });
    });
  });
});

// PERF-GUARD:END studio-nodes
/* ------------------------------------------------------------------ *
 * Studio surface — static shell + intercepted live data + bridge.
 * ------------------------------------------------------------------ */
server.get('/studio/:tenant/:course/*', (req, res, next) => {
  const tenantId = req.params.tenant;
  const courseId = req.params.course;
  const user = usermanager.getCurrentUser();
  const requested = req.params[0] || Constants.Filenames.Main;
  const masterTenantId = configuration.getConfig('masterTenantID');
  const studioKey = `studio-${tenantId}-${courseId}`;

  if (!user) return onAuthError();

  const isIndex = (requested === Constants.Filenames.Main);
  isIndex ? gateIndex() : gateAsset();

  function onAuthError() {
    logger.log('warn', `Studio: user '${user && user._id}' denied course '${courseId}' on tenant '${tenantId}'`);
    next(new StudioPermissionError());
  }

  function gateIndex() {
    if (!Array.isArray(req.session.studio)) req.session.studio = [];
    if (tenantId !== user.tenant._id.toString() && tenantId !== masterTenantId) return onAuthError();
    helpers.hasCoursePermission('*', user._id, tenantId, { _id: courseId }, (error, hasPermission) => {
      if (error) { logger.log('error', error); return onAuthError(); }
      if (!hasPermission) {
        const at = req.session.studio.indexOf(studioKey);
        if (at > -1) req.session.studio.splice(at, 1);
        return onAuthError();
      }
      if (req.session.studio.indexOf(studioKey) === -1) req.session.studio.push(studioKey);
      sendIndex();
    });
  }

  function gateAsset() {
    if (!Array.isArray(req.session.studio) || req.session.studio.indexOf(studioKey) === -1) {
      return res.status(404).end();
    }
    const basename = path.basename(requested);
    DATA_FILES.hasOwnProperty(basename) ? sendLiveData(basename) : sendStatic(requested);
  }

  // ---- live data: one assembly per page-open burst (deduped + short-TTL cached), no disk, no grunt ----
  function sendLiveData(basename) {
    getSanitizedCourse(tenantId, courseId, (err, sanitized) => {
      if (err) return next(err);
      if (sanitized.config && sanitized.config.build) delete sanitized.config.build;
      const lang = sanitized.config && sanitized.config._defaultLanguage;
      let payload = sanitized[DATA_FILES[basename]];
      if (payload === undefined) payload = [];
      const body = canvasNode.rewriteAssetPaths(JSON.stringify(payload), lang);
      res.set('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.type('application/json').send(body);
    });
  }

  // ---- static shell: framework bundle / css / fonts / assets / index ----
  function buildRoot() {
    return path.join(
      configuration.serverRoot, Constants.Folders.Temp, masterTenantId,
      Constants.Folders.Framework, Constants.Folders.AllCourses,
      tenantId, courseId, Constants.Folders.Build
    );
  }

  function sendStatic(file) {
    res.sendFile(file, { root: buildRoot() }, error => {
      if (!error) return;
      // res.sendFile's error callback can fire AFTER the response has already
      // been sent (or partially flushed) — e.g. the client disconnected
      // mid-transfer. Attempting any further response (redirect/status/end)
      // at that point throws ERR_HTTP_HEADERS_SENT and crashes the request
      // (confirmed via a real server log). Nothing more can be sent once
      // that's happened, so just log and stop.
      if (res.headersSent) {
        logger.log('warn', `Studio: sendFile error after headers were already sent for ${file}: ${error.message}`);
        return;
      }
      const filename = requestedCourseAssetFilename(file);
      if (!filename) return res.status(error.status || 404).end();
      findCourseAssetId(courseId, filename, (lookupErr, assetId) => {
        // Re-check — headers can become sent during this async DB round-trip too.
        if (res.headersSent) return;
        if (assetId) {
          return res.redirect(`/api/asset/serve/${assetId}`);
        }

        if (lookupErr) logger.log('warn', `Studio: asset fallback lookup failed for ${courseId}/${filename}: ${lookupErr.message}`);

      // Course assets only land in the build folder during a real grunt build,
      // but course JSON is served LIVE — so an asset picked since the last build
      // is referenced by the page while its file is still missing here. Fall
      // back to the asset record the course already links, keeping the preview
      // in step with the editor without forcing a rebuild.
        serveLiveCourseAsset(file, () => { if (!res.headersSent) res.status(error.status || 404).end(); });
      });
    });
  }

  // `course/<lang>/assets/<filename>` is what writeCourseAssets rewrites
  // `course/assets/<filename>` to, and sendLiveData applies the same rewrite.
  function serveLiveCourseAsset(file, onUnavailable) {
    const match = String(file).replace(/\\/g, '/').match(/(?:^|\/)course\/[^/]+\/assets\/([^/?#]+)$/i);
    if (!match) return onUnavailable();

    let filename;
    try {
      filename = decodeURIComponent(match[1]);
    } catch (e) {
      filename = match[1];
    }

    database.getDatabase(function (dbError, db) {
      if (dbError) return onUnavailable();
      db.retrieve('courseasset', { _courseId: courseId, _fieldName: filename }, function (findError, records) {
        if (findError || !records || !records.length) return onUnavailable();
        const assetId = records[0]._assetId;
        if (!assetId) return onUnavailable();
        if (res.headersSent) return;
        res.redirect(302, '/api/asset/serve/' + assetId);
      });
    });
  }

  function sendIndex() {
    // A canvas load starts here: drop this course's cached live JSON so the framework's six data requests read the DB's CURRENT state.
    liveCache.delete(tenantId + ':' + courseId);
    if (!Array.isArray(req.session.studio)) req.session.studio = [];
    if (req.session.studio.indexOf(studioKey) === -1) req.session.studio.push(studioKey);
    const fs = require('fs');
    const indexPath = path.join(buildRoot(), Constants.Filenames.Main);
    fs.readFile(indexPath, 'utf8', (err, html) => {
      if (err) {
        logger.log('warn', `Studio: no build shell for course '${courseId}'. Preview the course once to generate it.`);
        return res.status(404).send(renderNoShell(tenantId, courseId));
      }
      // The embedded page editor drives the iframe via direct same-origin DOM, so it
      // neither needs nor wants the postMessage bridge (its click/hover outlines would
      // double up with the editor's own selection visuals). Skip injection when the
      // caller marks itself embedded; the standalone Studio app omits the flag and
      // still receives the bridge.
      const injected = req.query.embedded
        ? html
        : html.replace('</body>', STUDIO_BRIDGE + '\n</body>');
      res.set('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.type('html').send(injected);
    });
  }
});

/* ------------------------------------------------------------------ *
 * Studio bridge — injected into the framework page; talks to the parent
 * (the standalone Studio app) over postMessage.
 *
 *   iframe → app : studio:ready | studio:selected {id,rect}
 *   app → iframe : studio:highlight {id}
 *
 * One editing model: clicking a component *selects* it; the app edits it in its
 * right-hand panel and persists via the engine content API. The bridge owns
 * selection visuals only — no inline contenteditable, no formatting toolbar — so
 * there is exactly one way to edit and nothing looks half-editable. Selection is
 * always live (no edit-mode switch). Model-first re-render (Adapt.data.set) is the
 * next step, delivered as a bundled framework plugin; injection avoids a rebuild.
 * ------------------------------------------------------------------ */
const STUDIO_BRIDGE = `
<style id="studio-bridge-style">
  .component{ position:relative; }
  .component:hover{ outline:2px solid rgba(23,105,138,.45); outline-offset:2px; cursor:pointer; }
  .component.studio-selected{ outline:2px solid #17698a; outline-offset:2px; }
  .studio-flash{ animation:studioFlash 1s ease; }
  @keyframes studioFlash{ 0%{ outline:3px solid #17698a; outline-offset:2px; } 100%{ outline:2px solid transparent; } }
</style>
<script>
(function(){
  var allowedOrigin = window.location.origin;
  function post(m){ try { window.parent.postMessage(Object.assign({ source:'adapt-studio' }, m), allowedOrigin); } catch(e){} }
  function rectOf(el){ var r = el.getBoundingClientRect(); return { top:r.top, left:r.left, width:r.width, height:r.height }; }

  function announceReady(){ post({ type:'studio:ready' }); }
  if (document.readyState === 'complete') setTimeout(announceReady, 400);
  else window.addEventListener('load', function(){ setTimeout(announceReady, 400); });

  window.addEventListener('message', function(e){
    if (e.source !== window.parent) return;
    if (e.origin !== allowedOrigin) return;
    var d = e.data || {};
    if (d.target !== 'adapt-studio') return;
    if (d.type === 'studio:highlight') highlight(d.id);
  });

  function clearSel(){ var s = document.querySelector('.component.studio-selected'); if (s) s.classList.remove('studio-selected'); }
  function select(c){ clearSel(); c.classList.add('studio-selected'); post({ type:'studio:selected', id:c.getAttribute('data-adapt-id'), rect:rectOf(c) }); }
  function highlight(id){
    var c = document.querySelector('.component[data-adapt-id="' + id + '"]'); if (!c) return;
    c.scrollIntoView({ behavior:'smooth', block:'center' });
    c.classList.add('studio-flash'); setTimeout(function(){ c.classList.remove('studio-flash'); }, 1000);
    select(c);
  }

  document.addEventListener('click', function(e){
    var c = e.target.closest && e.target.closest('.component'); if (!c) return;
    select(c);
  });
})();
</script>`;

/* ------------------------------------------------------------------ *
 * Tiny server-rendered landing (POC). The standalone app is the real UI.
 * ------------------------------------------------------------------ */
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function renderLanding(tenantId, courses) {
  const rows = courses.map(c => {
    const title = esc(c.title || c.displayTitle || '(untitled)');
    return `<a class="card" href="/studio/${esc(tenantId)}/${esc(c._id)}/">
      <span class="t">${title}</span><span class="go">Open in Studio →</span></a>`;
  }).join('');
  return `<!doctype html><html><head><meta charset="utf-8"><title>ADAPT Studio</title>
  <style>
    body{margin:0;font:15px/1.5 system-ui,sans-serif;background:#11151c;color:#eef}
    header{padding:24px 32px;background:#1f2430;display:flex;align-items:center;gap:14px}
    header h1{font-size:18px;margin:0;letter-spacing:.06em}
    header .pill{background:#2e7d32;border-radius:10px;padding:3px 10px;font-size:12px}
    .grid{padding:28px 32px;display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:14px}
    .card{display:flex;flex-direction:column;gap:10px;padding:18px;border-radius:12px;
      background:#1b212c;color:#eef;text-decoration:none;border:1px solid #2a313f;transition:.15s}
    .card:hover{border-color:#4f7cff;transform:translateY(-2px)}
    .card .t{font-weight:600}
    .card .go{font-size:12px;color:#8fa8ff}
    .empty{padding:40px;opacity:.7}
  </style></head><body>
  <header><h1>ADAPT&nbsp;STUDIO</h1><span class="pill">LIVE authoring · no rebuild</span></header>
  ${courses.length ? `<div class="grid">${rows}</div>` : `<p class="empty">No courses found for this tenant.</p>`}
  </body></html>`;
}

function renderNoShell(tenantId, courseId) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>Studio — shell missing</title>
  <style>body{font:15px/1.6 system-ui;background:#11151c;color:#eef;padding:48px;max-width:680px;margin:auto}
  code{background:#1f2430;padding:2px 6px;border-radius:4px}</style></head><body>
  <h2>No build shell for this course yet</h2>
  <p>Studio reuses the framework build as its render shell. This course has not been
  built. Open it once via the normal <strong>Preview</strong> to generate the shell, then
  reopen <code>/studio/${esc(tenantId)}/${esc(courseId)}/</code>.</p>
  <p><a style="color:#8fa8ff" href="/studio">← Back to Studio</a></p>
  </body></html>`;
}
