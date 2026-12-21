// REST handlers for the PWA export.
//   POST /api/pwa/analyze/:courseid                  dry run -> JSON report (same-origin only)
//   POST /api/pwa/export/:courseid                   starts an export -> 202 {jobId} (same-origin only)
//   GET  /api/pwa/export/:courseid/:jobid/events     SSE progress of an EXISTING job, final `result` event
//   GET  /api/pwa/download/:courseid/:jobid   the finished zip
//   GET  /api/pwa/cdn-status/:courseid                      is publishing to the CDN possible for this course?
//   POST /api/pwa/cdn-publish/:courseid/:jobid              publish a finished export to the CDN -> 202 {publishId}
//   GET  /api/pwa/cdn-publish/:courseid/:publishId/events   SSE progress of an EXISTING publish, final `result` event
//
// The POST body of /export is JSON: { appName?, iconDataUrl?, acknowledgeWarnings? } (see exportOptions.js).
// Final failures of both kinds of long running work arrive as the SSE event `server-error` {code, message}
// (not `error`, which EventStream/EventSource reserve for the connection itself).
//
// permissions.ignoreRoute() only bypasses the generic policy check, so every handler does its own
// authentication + tenant/course authorisation via helpers.hasCoursePermission (which also refuses
// cross-tenant access).
const crypto = require('crypto');
const EventStream = require('./eventStream');
const { parseExportBody } = require('./exportOptions');

const MAX_BUFFERED_EVENTS = 300;
const JOB_RETENTION_MS = 30 * 60 * 1000; // late subscribers can still read the outcome
const JOB_ID_RE = /^[a-f0-9-]{36}$/;

const STATUS_BY_CODE = {
  PWA_BAD_COURSE: 400,
  PWA_BAD_MODE: 400,
  PWA_LOCKED: 409,
  PWA_NO_BUILD: 404,
  PWA_BAD_APP_NAME: 400,
  PWA_ICON_INVALID: 400,
  PWA_JOB_NOT_SUCCESSFUL: 409,
  PWA_CDN_LOCKED: 409,
  PWA_CDN_NO_PACKAGE: 404,
  PWA_CDN_UNAVAILABLE: 503
};

function defaultDeps() {
  return {
    getCurrentUser: () => require('../usermanager').getCurrentUser(),
    hasCoursePermission: (...args) => require('../helpers').hasCoursePermission(...args),
    jobRunner: require('./jobRunner'),
    cdnPublisher: require('./cdnPublisher').createCdnPublisher(),
    logger: require('../logger')
  };
}

function createHandlers(overrides) {
  const deps = Object.assign(defaultDeps(), overrides || {});
  const { jobRunner, cdnPublisher } = deps;

  function sendJsonError(res, status, code, message) {
    res.status(status).json({ success: false, code, message });
  }

  function checkCourseAccess(user, courseId, action) {
    return new Promise((resolve) => {
      deps.hasCoursePermission(action, user._id, user.tenant._id, { _id: courseId }, (error, allowed) => {
        if (error) return resolve({ allowed: false, notFound: /not found/i.test(error.message) });
        resolve({ allowed: !!allowed });
      });
    });
  }

  /** Authenticate + authorise. Responds and returns null when the request must not proceed. */
  async function authorise(req, res, action) {
    const user = deps.getCurrentUser();
    if (!user || !user._id || !user.tenant || !user.tenant._id) {
      sendJsonError(res, 403, 'not-authenticated', 'Authentication required');
      return null;
    }
    const courseId = req.params.courseid;
    if (!jobRunner.isValidCourseId(courseId)) {
      sendJsonError(res, 400, 'PWA_BAD_COURSE', 'Invalid course id');
      return null;
    }
    const access = await checkCourseAccess(user, courseId, action);
    if (!access.allowed) {
      if (access.notFound) sendJsonError(res, 404, 'not-found', 'Course not found');
      else sendJsonError(res, 403, 'access-denied', 'You do not have access to this course');
      return null;
    }
    return user;
  }

  function failure(res, error) {
    deps.logger.log('error', 'PWA job failed: ' + error.message, error);
    const status = STATUS_BY_CODE[error.code] || 500;
    sendJsonError(res, status, error.code || 'PWA_FAILED', error.message);
  }

  /**
   * The app has no CSRF token mechanism (session cookie only), so jobs are started via POST (not sent
   * cross-site under the SameSite=Lax default) and we additionally require a same-origin request that
   * carries a custom header. Browsers cannot add a custom header cross-origin without a CORS preflight,
   * which this API never grants.
   */
  function isTrustedRequest(req) {
    const header = name => (typeof req.get === 'function' ? req.get(name) : (req.headers || {})[name.toLowerCase()]);
    if (String(header('X-Requested-With') || '').toLowerCase() !== 'xmlhttprequest') return false;
    if (String(header('Sec-Fetch-Site') || '').toLowerCase() === 'cross-site') return false;
    const origin = header('Origin');
    if (origin) {
      const host = header('X-Forwarded-Host') || header('Host');
      let originHost;
      try { originHost = new URL(origin).host; } catch (e) { return false; }
      if (!host || originHost !== String(host).split(',')[0].trim()) return false;
    }
    return true;
  }

  /** Authenticate + authorise + same-origin check, for the routes that START work. */
  async function authoriseStart(req, res) {
    if (!isTrustedRequest(req)) {
      sendJsonError(res, 403, 'PWA_BAD_ORIGIN', 'Cross-site or unmarked request refused');
      return null;
    }
    return authorise(req, res, 'update');
  }

  async function analyze(req, res) {
    const user = await authoriseStart(req, res);
    if (!user) return;
    try {
      const { report } = await jobRunner.runJob({ courseId: req.params.courseid, tenantId: user.tenant._id, mode: 'analyze' });
      res.json(report);
    } catch (error) {
      failure(res, error);
    }
  }

  // ---- long running work (export jobs, CDN publishes): POST starts, GET .../events only observes
  // (events are buffered per record). record = { id, courseId, tenantId, events: [], final, streams: Set<EventStream> }
  const jobs = new Map(); // jobId -> record (+ nothing else)
  const publishes = new Map(); // publishId -> record (+ jobId)

  function broadcast(store, job, name, data) {
    if (name === 'progress') {
      job.events.push(data);
      if (job.events.length > MAX_BUFFERED_EVENTS) job.events.splice(0, job.events.length - MAX_BUFFERED_EVENTS);
    } else {
      job.final = { name, data };
    }
    job.streams.forEach(stream => stream.send(name, data));
    if (job.final) {
      job.streams.forEach(stream => stream.end());
      job.streams.clear();
      const timer = setTimeout(() => store.delete(job.id), JOB_RETENTION_MS);
      if (timer.unref) timer.unref();
    }
  }

  async function exportCourse(req, res) {
    const user = await authoriseStart(req, res);
    if (!user) return;
    const courseId = req.params.courseid;
    let options;
    try {
      options = parseExportBody(req.body);
    } catch (error) {
      return sendJsonError(res, STATUS_BY_CODE[error.code] || 400, error.code || 'PWA_BAD_REQUEST', error.message);
    }
    if (jobRunner.locks.has(courseId)) {
      return sendJsonError(res, 409, 'PWA_LOCKED', 'A PWA job is already running for this course');
    }
    const job = { id: crypto.randomUUID(), courseId, tenantId: user.tenant._id, events: [], final: null, streams: new Set() };
    jobs.set(job.id, job);
    // runJob claims the per-course lock synchronously, so a concurrent POST gets the 409 above.
    const running = jobRunner.runJob({
      jobId: job.id,
      courseId,
      tenantId: user.tenant._id,
      mode: 'export',
      appName: options.appName,
      icon: options.icon,
      acknowledgeWarnings: options.acknowledgeWarnings,
      progress: (event) => {
        if (event.step === 'rewrite' && /^rewrite /.test(event.message)) {
          return deps.logger.log('debug', `PWA ${courseId}: ${event.message}`); // each rewrite is logged, not streamed
        }
        broadcast(jobs, job, 'progress', event);
      }
    });
    running.then((out) => {
      broadcast(jobs, job, 'result', {
        jobId: out.jobId,
        status: out.status,
        downloadUrl: out.zipFile ? `/api/pwa/download/${courseId}/${out.jobId}` : null,
        zipBytes: out.zipBytes || 0,
        report: out.report
      });
    }, (error) => {
      deps.logger.log('error', 'PWA export failed: ' + error.message, error);
      broadcast(jobs, job, 'server-error', errorPayload(error));
    });
    res.status(202).json({ jobId: job.id });
  }

  /** SSE `server-error` payload: {code, message[, details]}. */
  function errorPayload(error, fallbackCode = 'PWA_FAILED') {
    const payload = { code: (error && error.code) || fallbackCode, message: error.message };
    if (error && error.details) payload.details = error.details;
    return payload;
  }

  /** Read-only: replays buffered events of an existing job, then follows it. Never starts work. */
  async function exportEvents(req, res) {
    const user = await authorise(req, res, 'update');
    if (!user) return;
    follow(jobs, req.params.jobid, 'Export job not found', req, res, user);
  }

  function follow(store, id, notFoundMessage, req, res, user) {
    const job = store.get(id);
    if (!job || job.courseId !== req.params.courseid || job.tenantId !== user.tenant._id) {
      return sendJsonError(res, 404, 'not-found', notFoundMessage);
    }
    const stream = new EventStream(res);
    job.events.forEach(event => stream.progress(event));
    if (job.final) {
      stream.send(job.final.name, job.final.data);
      return stream.end();
    }
    job.streams.add(stream);
    if (typeof req.on === 'function') req.on('close', () => job.streams.delete(stream));
  }

  // ---- CDN ("learner link")

  const isSuccessfulExport = job => !!job.final && job.final.name === 'result' &&
    ['completed', 'completed_with_warnings'].includes(job.final.data.status) && !!job.final.data.downloadUrl;

  async function cdnStatus(req, res) {
    const user = await authorise(req, res, 'update');
    if (!user) return;
    try {
      res.json(await cdnPublisher.getStatus(req.params.courseid));
    } catch (error) {
      failure(res, error);
    }
  }

  async function cdnPublish(req, res) {
    const user = await authoriseStart(req, res);
    if (!user) return;
    const { courseid: courseId, jobid: jobId } = req.params;
    const job = JOB_ID_RE.test(String(jobId)) ? jobs.get(jobId) : null;
    if (!job || job.courseId !== courseId || job.tenantId !== user.tenant._id) {
      return sendJsonError(res, 404, 'not-found', 'Export job not found');
    }
    if (!isSuccessfulExport(job)) {
      return sendJsonError(res, 409, 'PWA_JOB_NOT_SUCCESSFUL', 'Only a successfully finished export can be published');
    }
    const busy = () => sendJsonError(res, 409, 'PWA_CDN_LOCKED', 'A CDN publish is already running for this course');
    if (cdnPublisher.locks.has(courseId)) return busy();
    let status;
    try { status = await cdnPublisher.getStatus(courseId); } catch (error) { return failure(res, error); }
    if (!status.available) return sendJsonError(res, 503, 'PWA_CDN_UNAVAILABLE', status.reason);
    if (cdnPublisher.locks.has(courseId)) return busy(); // lost a race while checking availability

    const record = { id: crypto.randomUUID(), courseId, tenantId: user.tenant._id, jobId, events: [], final: null, streams: new Set() };
    publishes.set(record.id, record);
    // publish() claims the per-course lock synchronously
    cdnPublisher.publish({
      courseId,
      jobId,
      publishId: record.id,
      progress: event => broadcast(publishes, record, 'progress', event)
    }).then((result) => {
      broadcast(publishes, record, 'result', result);
    }, (error) => {
      deps.logger.log('error', 'PWA CDN publish failed: ' + error.message, error);
      // only our own (already redacted) errors are shown; anything unexpected gets a generic message
      const known = error && error.name === 'PwaError';
      broadcast(publishes, record, 'server-error', known
        ? errorPayload(error)
        : { code: 'PWA_CDN_FAILED', message: 'Publishing to the CDN failed' });
    });
    res.status(202).json({ publishId: record.id });
  }

  async function cdnPublishEvents(req, res) {
    const user = await authorise(req, res, 'update');
    if (!user) return;
    follow(publishes, req.params.publishId, 'Publish not found', req, res, user);
  }

  async function download(req, res) {
    const user = await authorise(req, res, 'read');
    if (!user) return;
    const file = jobRunner.getJobZip(req.params.courseid, req.params.jobid);
    if (!file) return sendJsonError(res, 404, 'not-found', 'Export not found');
    res.download(file, `pwa-${req.params.courseid}.zip`);
  }

  return { analyze, exportCourse, exportEvents, download, cdnStatus, cdnPublish, cdnPublishEvents };
}

function register(rest, handlers) {
  const h = handlers || createHandlers();
  rest.post('/pwa/analyze/:courseid', h.analyze);
  rest.post('/pwa/export/:courseid', h.exportCourse);
  rest.get('/pwa/export/:courseid/:jobid/events', h.exportEvents);
  rest.get('/pwa/download/:courseid/:jobid', h.download);
  rest.get('/pwa/cdn-status/:courseid', h.cdnStatus);
  rest.post('/pwa/cdn-publish/:courseid/:jobid', h.cdnPublish);
  rest.get('/pwa/cdn-publish/:courseid/:publishId/events', h.cdnPublishEvents);
}

module.exports = { createHandlers, register };
