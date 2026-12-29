// Orchestrates a PWA analysis (dry run) or export for one course.
//  - one job per course at a time (in-process lock)
//  - the published BUILD_FOLDER is only ever READ; work happens in a staging copy:
//      temp/<masterTenantID>/pwa/<courseId>/<jobId>/package
const crypto = require('crypto');
const path = require('path');
const fs = require('fs-extra');
const archiver = require('archiver');

const { analyzeBuild, listFiles } = require('./analyzer');
const { createDownloader } = require('./downloader');
const { rewritePackage } = require('./rewriter');
const { ReportBuilder, addAnalysis, REPORT_STATUS, foundInLabel } = require('./report');
const { packagePwa } = require('./pwaPackager');
const { validatePwaPackage, scanCourseAssets } = require('./validator');
const { buildIssues } = require('./issues');
const { renderReportHtml, readmeText } = require('./reportHtml');
const { PwaError } = require('./pwaError');
const { sanitizeAppName, MIN_ICON_SIZE } = require('./appIdentity');

const JOB_TTL_MS = 24 * 60 * 60 * 1000;
const JOB_ID_RE = /^[a-f0-9-]{36}$/;
const COURSE_ID_RE = /^[a-f0-9]{24}$/i;

const locks = new Map(); // courseId -> jobId

/** True for a dotfile directly inside the build folder (publisher build-only markers). */
function isBuildMarker(buildFolder, src) {
  const rel = path.relative(buildFolder, src);
  return !!rel && !rel.includes(path.sep) && rel.startsWith('.');
}

/* ------------------------------------------------------------------ paths & defaults */

function defaultDeps() {
  // everything that needs the running application is required lazily so the pure modules stay testable
  const configuration = () => require('../configuration');
  const Constants = () => require('../outputmanager').Constants;
  const masterTenantId = () => configuration().getConfig('masterTenantID');
  return {
    getBuildFolder(courseId, tenantId) {
      return path.join(configuration().tempDir, masterTenantId(), Constants().Folders.Framework,
        Constants().Folders.AllCourses, tenantId, courseId, Constants().Folders.Build);
    },
    getPwaRoot() {
      return path.join(configuration().tempDir, masterTenantId(), 'pwa');
    },
    getJobsRoot(courseId) {
      return path.join(configuration().tempDir, masterTenantId(), 'pwa', courseId);
    },
    // Same mechanism as cdn/routes/outputHelper.js#triggerPublish
    publish(courseId) {
      return new Promise((resolve, reject) => {
        const app = require('../..')();
        app.outputmanager.getOutputPlugin(configuration().getConfig('outputPlugin'), (error, plugin) => {
          if (error) return reject(error);
          plugin.publish(courseId, Constants().Modes.Publish, null, null, (err, result) => err ? reject(err) : resolve(result));
        });
      });
    },
    createDownloader,
    now: () => new Date()
  };
}

function isValidCourseId(id) { return typeof id === 'string' && COURSE_ID_RE.test(id); }
function isValidJobId(id) { return typeof id === 'string' && JOB_ID_RE.test(id); }

function zipPathFor(jobsRoot, courseId, jobId) {
  return path.join(jobsRoot, jobId, `pwa-${courseId}.zip`);
}

/** Resolve a finished job's zip, validating ids so no path traversal is possible. */
function getJobZip(courseId, jobId, deps = defaultDeps()) {
  if (!isValidCourseId(courseId) || !isValidJobId(jobId)) return null;
  const file = zipPathFor(deps.getJobsRoot(courseId), courseId, jobId);
  return fs.existsSync(file) ? file : null;
}

/** Folder that holds the job folders (and zips) of a course. */
function getJobsRoot(courseId, deps = defaultDeps()) {
  return deps.getJobsRoot(courseId);
}

async function cleanupOldJobs(jobsRoot, now = Date.now()) {
  if (!(await fs.pathExists(jobsRoot))) return;
  for (const name of await fs.readdir(jobsRoot)) {
    const dir = path.join(jobsRoot, name);
    try {
      const stat = await fs.stat(dir);
      if (now - stat.mtimeMs > JOB_TTL_MS) await fs.remove(dir);
    } catch (e) { /* best effort */ }
  }
}

/**
 * Removes expired job folders (<pwaRoot>/<courseId>/<jobId>) across ALL courses, so a ZIP of a course that is
 * never exported or checked again does not stay on disk. Never touches anything outside pwaRoot, skips courses
 * that have a running job and any job whose folder (or direct children, e.g. the zip or a CDN work folder)
 * was modified within the TTL, and removes course folders that end up empty. Errors are swallowed.
 * @param {string} pwaRoot
 * @param {{now?:number, ttlMs?:number, fsApi?:object, isCourseBusy?:(courseId:string)=>boolean}} [opts]
 * @returns {Promise<number>} number of removed job folders
 */
async function sweepExpiredJobs(pwaRoot, opts = {}) {
  const now = opts.now === undefined ? Date.now() : opts.now;
  const ttl = opts.ttlMs === undefined ? JOB_TTL_MS : opts.ttlMs;
  const api = opts.fsApi || fs;
  const busy = opts.isCourseBusy || (id => locks.has(id));
  let removed = 0;
  try {
    if (!pwaRoot || !(await api.pathExists(pwaRoot))) return 0;
    for (const courseId of await api.readdir(pwaRoot)) {
      if (!isValidCourseId(courseId) || busy(courseId)) continue;
      const courseDir = path.join(pwaRoot, courseId);
      try {
        if (!(await api.stat(courseDir)).isDirectory()) continue;
        for (const jobId of await api.readdir(courseDir)) {
          const jobDir = path.join(courseDir, jobId);
          try {
            if (!isValidJobId(jobId)) continue;
            const stat = await api.stat(jobDir);
            let newest = stat.mtimeMs;
            if (stat.isDirectory()) {
              for (const child of await api.readdir(jobDir)) {
                try { newest = Math.max(newest, (await api.stat(path.join(jobDir, child))).mtimeMs); } catch (e) { /* vanished */ }
              }
            }
            if (now - newest > ttl) { await api.remove(jobDir); removed++; }
          } catch (e) { /* best effort */ }
        }
        if (!(await api.readdir(courseDir)).length) await api.remove(courseDir);
      } catch (e) { /* best effort */ }
    }
  } catch (e) { /* best effort */ }
  return removed;
}

let sweepTimers = null;

/**
 * Starts the one-off (delayed) + hourly sweep. Idempotent; timers are unref'd so they never keep the process alive.
 * @param {{getPwaRoot?:()=>string, firstDelayMs?:number, intervalMs?:number, log?:(msg:string)=>void, sweep?:Function}} [opts]
 * @returns {{stop:()=>void}|null} null when already started
 */
function startSweeper(opts = {}) {
  if (sweepTimers) return null;
  const getPwaRoot = opts.getPwaRoot || (() => defaultDeps().getPwaRoot());
  const sweep = opts.sweep || sweepExpiredJobs;
  const log = opts.log || (() => {});
  const run = () => {
    let root;
    try { root = getPwaRoot(); } catch (e) { return log('PWA cleanup skipped: ' + e.message); }
    Promise.resolve(sweep(root)).then(
      n => { if (n) log(`PWA cleanup removed ${n} expired export(s)`); },
      e => log('PWA cleanup failed: ' + e.message)
    );
  };
  const first = setTimeout(run, opts.firstDelayMs === undefined ? 10000 : opts.firstDelayMs);
  const every = setInterval(run, opts.intervalMs || 60 * 60 * 1000);
  [first, every].forEach(t => t.unref && t.unref());
  sweepTimers = {
    stop() { clearTimeout(first); clearInterval(every); sweepTimers = null; }
  };
  return sweepTimers;
}

/* ------------------------------------------------------------------ validation */

/** Static validation of a rewritten package (no browser, no network). */
async function validatePackage(root, { map, builder }) {
  for (const [url, local] of map) {
    if (!(await fs.pathExists(path.join(root, ...local.split('/'))))) {
      builder.addError(`Downloaded file missing from package: ${local} (${url})`);
    }
  }
  const files = await listFiles(root);
  for (const rel of files) {
    if (rel.startsWith('course/') && rel.endsWith('.json')) {
      try { JSON.parse(await fs.readFile(path.join(root, rel), 'utf8')); } catch (e) {
        builder.addError(`Invalid JSON after rewrite: ${rel} (${e.message})`);
      }
    }
  }
  const after = await analyzeBuild(root);
  after.refs.filter(r => r.action === 'download' && map.has(r.url)).forEach(r => {
    builder.addError(`Reference still points at the remote URL after rewrite: ${r.url} in ${foundInLabel(r)}`);
  });
}

/* ------------------------------------------------------------------ zip */

async function writeZip(packageDir, zipFile, report) {
  // Written as real files: archiver 3.x records a 0 uncompressed size for archive.append() entries
  // (adm-zip then reads them as empty), whereas files added via directory() are recorded correctly.
  await fs.writeFile(path.join(packageDir, 'pwa-report.json'), JSON.stringify(report, null, 2));
  await fs.writeFile(path.join(packageDir, 'pwa-report.html'), renderReportHtml(report));
  await fs.writeFile(path.join(packageDir, 'README-offline.txt'), readmeText(report.app && report.app.name));
  return new Promise((resolve, reject) => {
    const output = fs.createWriteStream(zipFile);
    const archive = archiver('zip', { zlib: { level: 6 } });
    output.on('close', () => resolve(archive.pointer()));
    output.on('error', reject);
    archive.on('error', reject);
    archive.pipe(output);
    archive.directory(packageDir, false);
    archive.finalize();
  });
}

/* ------------------------------------------------------------------ acknowledgement gate */

/**
 * Server-side gate: an export that has warnings (validation warnings) or items that will not be available
 * offline only proceeds when the caller explicitly acknowledged them (acknowledgeWarnings === true).
 * Errors are handled separately by the validator gate (status failed, no zip).
 */
async function assertWarningsAcknowledged(builder, acknowledged, root) {
  const warnings = builder.warnings.length;
  const notAvailableOffline = builder.notAvailable.size;
  if (acknowledged === true || (!warnings && !notAvailableOffline)) return;
  throw new PwaError('PWA_WARNINGS_NOT_ACKNOWLEDGED',
    `The export has ${warnings} warning(s) and ${notAvailableOffline} item(s) that will not be available offline. ` +
    'Review them and confirm (acknowledgeWarnings: true) to continue.',
    { warnings, notAvailableOffline, report: await reviewWithIssues(builder, root) });
}

/** The capped review report plus issues computed from the COMPLETE report, so counts stay true when lists are capped. */
async function reviewWithIssues(builder, root) {
  const review = reviewReport(builder);
  try {
    if (root) Object.assign(review, await issueFields(builder.build(REPORT_STATUS.Analyzed), root, builder.errorMeta));
  } catch (e) { /* the UI falls back to the raw lists */ }
  return review;
}

async function issueFields(report, root, errorMeta) {
  const { issues, totals, truncated } = await buildIssues(report, root, { errorMeta });
  return { issues, issueTotals: totals, issuesTruncated: truncated };
}

/** Adds the friendly, located issue list (report.issues). Best effort: the raw lists stay usable without it. */
async function withIssues(report, root, errorMeta) {
  try { if (root) Object.assign(report, await issueFields(report, root, errorMeta)); } catch (e) { /* the UI falls back to the raw lists */ }
  return report;
}

const REVIEW_LIST_CAP = 200;

/**
 * The same shape the analyze endpoint returns (status "analyzed"), so the UI can show the findings of the export
 * for acknowledgement. Contains only what a report already exposes; lists are capped so the SSE event stays small.
 */
function reviewReport(builder) {
  const r = builder.build(REPORT_STATUS.Analyzed);
  const cap = list => list.slice(0, REVIEW_LIST_CAP);
  r.downloaded = [];
  r.notAvailableOffline = cap(r.notAvailableOffline);
  r.runtimeServices = cap(r.runtimeServices);
  r.validation = { errors: cap(r.validation.errors), warnings: cap(r.validation.warnings) };
  return r;
}

/* ------------------------------------------------------------------ job */

/**
 * @param {object} opts
 * @param {string} opts.courseId
 * @param {string} [opts.jobId] caller-chosen id (so a route can hand it out before the job finishes)
 * @param {string} opts.tenantId tenant of the requesting user (build folders are tenant scoped)
 * @param {'analyze'|'export'} opts.mode
 * @param {(event:{step:string,message:string,done?:number,total?:number})=>void} [opts.progress]
 * @param {string} [opts.appName] user chosen app name (already sanitised by appIdentity.sanitizeAppName)
 * @param {{buffer:Buffer,format:string,width:number,height:number}} [opts.icon] validated uploaded icon (appIdentity.parseIconDataUrl)
 * @param {boolean} [opts.acknowledgeWarnings] must be true for an export that has warnings / not-available items
 * @param {object} [opts.sharpLoader] test hook forwarded to the icon generation
 * @param {object} [opts.deps] injectable dependencies (tests)
 * @param {object} [opts.downloaderOptions] forwarded to createDownloader (limits, tests)
 */
async function runJob(opts) {
  const { courseId, tenantId, mode } = opts;
  const progress = opts.progress || (() => {});
  const deps = Object.assign(defaultDeps(), opts.deps || {});
  if (!isValidCourseId(courseId)) throw new PwaError('PWA_BAD_COURSE', 'Invalid course id');
  if (!['analyze', 'export'].includes(mode)) throw new PwaError('PWA_BAD_MODE', 'Invalid mode');
  if (locks.has(courseId)) throw new PwaError('PWA_LOCKED', 'A PWA job is already running for this course');
  const appName = sanitizeAppName(opts.appName); // throws PWA_BAD_APP_NAME
  const icon = opts.icon || null;
  if (icon && (!Buffer.isBuffer(icon.buffer) || !(icon.width >= MIN_ICON_SIZE) || icon.width !== icon.height)) {
    throw new PwaError('PWA_ICON_INVALID', 'The app icon is not a validated square image');
  }

  const jobId = isValidJobId(opts.jobId) ? opts.jobId : crypto.randomUUID();
  locks.set(courseId, jobId);
  const jobsRoot = deps.getJobsRoot(courseId);
  const jobDir = path.join(jobsRoot, jobId);
  const packageDir = path.join(jobDir, 'package');
  const builder = new ReportBuilder({ courseId, now: deps.now });
  const say = (step, message, extra) => progress(Object.assign({ step, message }, extra));
  const keepJob = { value: false };

  try {
    await cleanupOldJobs(jobsRoot);

    say('publish', 'Building course (publish)');
    await deps.publish(courseId);

    const buildFolder = deps.getBuildFolder(courseId, tenantId);
    if (!(await fs.pathExists(path.join(buildFolder, 'index.html')))) {
      throw new PwaError('PWA_NO_BUILD', 'Published build not found for this course');
    }

    say('stage', 'Copying build to staging folder');
    await fs.ensureDir(jobDir);
    // BUILD_FOLDER is never modified. Top-level dotfiles are publisher build markers (.build-hash, .custom-style-hash,
    // .compiled-style-hash): not course content, and hosts that deny dotfiles would fail precaching them.
    await fs.copy(buildFolder, packageDir, { filter: src => !isBuildMarker(buildFolder, src) });

    const downloader = deps.createDownloader(Object.assign({}, opts.downloaderOptions, {
      root: mode === 'export' ? packageDir : undefined
    }));

    say('analyze', 'Analysing course for remote references');
    const analysis = await analyzeBuild(packageDir, {
      fetchCss: downloader.fetchCss,
      log: m => say('analyze', m)
    });
    addAnalysis(builder, analysis);
    if (mode === 'export') await assertWarningsAcknowledged(builder, opts.acknowledgeWarnings, packageDir); // early: before any download

    const downloads = analysis.refs.filter(r => r.action === 'download');
    const foundIn = new Map();
    downloads.forEach(r => {
      if (!foundIn.has(r.url)) foundIn.set(r.url, []);
      const label = foundInLabel(r);
      if (!foundIn.get(r.url).includes(label)) foundIn.get(r.url).push(label);
    });

    if (mode === 'analyze') {
      for (const [url, res] of Object.entries(analysis.cssResults)) {
        if (res.outcome !== 'ok') builder.addDownloadFailure(url, res.outcome, res.reason, foundIn.get(url));
      }
      // content checks that need no packaging (missing local assets, invalid collection JSON); package checks
      // (manifest, sw.js, icons, precache) only exist after the export packages the build
      say('validate', 'Checking local asset references');
      (await scanCourseAssets(packageDir)).forEach(f => builder.addError(f.message, f));
      return { jobId, status: REPORT_STATUS.Analyzed, report: await withIssues(builder.build(REPORT_STATUS.Analyzed), packageDir, builder.errorMeta) };
    }

    // ---- export: download -> rewrite -> validate -> zip
    const items = downloads.map(r => ({ url: r.url, isCss: r.isCss }));
    say('download', `Downloading ${new Set(items.map(i => i.url)).size} remote assets`);
    const results = await downloader.downloadAll(items, (done, total, entry) =>
      say('download', `Downloaded ${done}/${total}`, { done, total, outcome: entry.outcome }));

    const map = new Map();
    const downloadedCss = [];
    const cssUrls = new Set(items.filter(i => i.isCss).map(i => i.url));
    for (const [url, entry] of results) {
      if (entry.outcome === 'ok') {
        map.set(url, entry.localPath);
        builder.addDownloaded({
          url, localPath: entry.localPath, bytes: entry.bytes, contentType: entry.contentType, foundIn: foundIn.get(url)
        });
        if (cssUrls.has(url)) downloadedCss.push({ localPath: entry.localPath, finalUrl: entry.finalUrl || url });
      } else {
        builder.addDownloadFailure(url, entry.outcome, entry.reason, foundIn.get(url));
      }
    }

    say('rewrite', 'Rewriting references to local copies');
    const { rewrites, filesRewritten } = await rewritePackage(packageDir, {
      map, downloadedCss, log: m => say('rewrite', m)
    });
    builder.totals.rewrites = rewrites.length;
    builder.totals.filesRewritten = filesRewritten;

    say('validate', 'Validating package');
    await validatePackage(packageDir, { map, builder });

    say('package', 'Creating manifest, icons and service worker');
    const pwa = await packagePwa(packageDir, {
      courseId, now: deps.now, log: m => say('package', m), appName, icon, sharpLoader: opts.sharpLoader
    });
    pwa.warnings.forEach(w => builder.addWarning(w));
    builder.app = {
      name: pwa.appName,
      nameSource: appName ? 'user' : 'course',
      icon: { source: pwa.iconSource, mode: pwa.iconMode }
    };
    pwa.disabled.forEach(d => d.services.forEach(svc =>
      builder.markDisabledForOffline(svc, `${d.key} in ${d.file} (${d.urlsCleared} endpoint URL(s) removed)`, d.category)));
    builder.addRuntimeService({
      service: 'offline-progress', category: 'tracking', impact: 'low',
      reason: 'Progress and bookmark are stored in localStorage on the device (offline-progress.js).', suggestion: ''
    });
    builder.markDisabledForOffline('offline-progress', 'replaced by localStorage progress', 'tracking');
    builder.services.get('offline-progress').status = 'localStorage persistence enabled';

    say('validate', 'Running PWA package checks');
    const allowedUrls = new Set();
    builder.notAvailable.forEach(n => allowedUrls.add(n.url));
    builder.services.forEach(sv => sv.urls.forEach(u => allowedUrls.add(u)));
    const gate = await validatePwaPackage(packageDir, { allowedUrls, limits: opts.validatorLimits });
    const assetOwners = new Map((gate.assetFindings || []).map(f => [f.message, f]));
    gate.errors.forEach(e => builder.addError(e, assetOwners.get(e)));
    gate.warnings.forEach(w => builder.addWarning(w));

    const hasErrors = builder.errors.length > 0;
    const hasNotes = builder.warnings.length > 0 || builder.notAvailable.size > 0;
    const status = hasErrors ? REPORT_STATUS.Failed
      : (hasNotes ? REPORT_STATUS.CompletedWithWarnings : REPORT_STATUS.Completed);
    const report = await withIssues(builder.build(status), packageDir, builder.errorMeta);
    if (hasErrors) return { jobId, status, report };
    await assertWarningsAcknowledged(builder, opts.acknowledgeWarnings, packageDir); // all warnings are known now; nothing is zipped without consent

    say('zip', 'Creating zip');
    const zipFile = zipPathFor(jobsRoot, courseId, jobId);
    const bytes = await writeZip(packageDir, zipFile, report);
    keepJob.value = true;
    return { jobId, status, report, zipFile, zipBytes: bytes };
  } finally {
    locks.delete(courseId);
    try {
      if (keepJob.value) await fs.remove(packageDir); // keep only the zip
      else await fs.remove(jobDir);
    } catch (e) { /* best effort */ }
  }
}

module.exports = {
  runJob,
  getJobZip,
  getJobsRoot,
  validatePackage,
  isBuildMarker,
  cleanupOldJobs,
  sweepExpiredJobs,
  startSweeper,
  reviewReport,
  isValidCourseId,
  isValidJobId,
  PwaError,
  locks
};
