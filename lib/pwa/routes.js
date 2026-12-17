// REST handlers for the PWA export.
//   POST /api/pwa/analyze/:courseid                  dry run -> JSON report (same-origin only)
//   POST /api/pwa/export/:courseid                   starts an export -> 202 {jobId} (same-origin only)
//   GET  /api/pwa/export/:courseid/:jobid/events     SSE progress of an EXISTING job, final `result` event
//   GET  /api/pwa/download/:courseid/:jobid   the finished zip
//
// permissions.ignoreRoute() only bypasses the generic policy check, so every handler does its own
// authentication + tenant/course authorisation via helpers.hasCoursePermission (which also refuses
// cross-tenant access).
const crypto = require('crypto');
const EventStream = require('./eventStream');

const MAX_BUFFERED_EVENTS = 300;
const JOB_RETENTION_MS = 30 * 60 * 1000; // late subscribers can still read the outcome

const STATUS_BY_CODE = {
  PWA_BAD_COURSE: 400,
  PWA_BAD_MODE: 400,
  PWA_LOCKED: 409,
  PWA_NO_BUILD: 404
};

function defaultDeps() {
  return {
    getCurrentUser: () => require('../usermanager').getCurrentUser(),
    hasCoursePermission: (...args) => require('../helpers').hasCoursePermission(...args),
    jobRunner: require('./jobRunner'),
    logger: require('../logger')
  };
}

function createHandlers(overrides) {
  const deps = Object.assign(defaultDeps(), overrides || {});
  const { jobRunner } = deps;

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

  // ---- export jobs: POST starts, GET .../events only observes (events are buffered per job)
  const jobs = new Map(); // jobId -> { id, courseId, tenantId, events: [], final, streams: Set<EventStream> }

  function broadcast(job, name, data) {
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
      const timer = setTimeout(() => jobs.delete(job.id), JOB_RETENTION_MS);
      if (timer.unref) timer.unref();
    }
  }

  async function exportCourse(req, res) {
    const user = await authoriseStart(req, res);
    if (!user) return;
    const courseId = req.params.courseid;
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
      progress: (event) => {
        if (event.step === 'rewrite' && /^rewrite /.test(event.message)) {
          return deps.logger.log('debug', `PWA ${courseId}: ${event.message}`); // each rewrite is logged, not streamed
        }
        broadcast(job, 'progress', event);
      }
    });
    running.then((out) => {
      broadcast(job, 'result', {
        jobId: out.jobId,
        status: out.status,
        downloadUrl: out.zipFile ? `/api/pwa/download/${courseId}/${out.jobId}` : null,
        zipBytes: out.zipBytes || 0,
        report: out.report
      });
    }, (error) => {
      deps.logger.log('error', 'PWA export failed: ' + error.message, error);
      broadcast(job, 'server-error', { message: error.message });
    });
    res.status(202).json({ jobId: job.id });
  }

  /** Read-only: replays buffered events of an existing job, then follows it. Never starts work. */
  async function exportEvents(req, res) {
    const user = await authorise(req, res, 'update');
    if (!user) return;
    const job = jobs.get(req.params.jobid);
    if (!job || job.courseId !== req.params.courseid || job.tenantId !== user.tenant._id) {
      return sendJsonError(res, 404, 'not-found', 'Export job not found');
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

  async function download(req, res) {
    const user = await authorise(req, res, 'read');
    if (!user) return;
    const file = jobRunner.getJobZip(req.params.courseid, req.params.jobid);
    if (!file) return sendJsonError(res, 404, 'not-found', 'Export not found');
    res.download(file, `pwa-${req.params.courseid}.zip`);
  }

  return { analyze, exportCourse, exportEvents, download };
}

function register(rest, handlers) {
  const h = handlers || createHandlers();
  rest.post('/pwa/analyze/:courseid', h.analyze);
  rest.post('/pwa/export/:courseid', h.exportCourse);
  rest.get('/pwa/export/:courseid/:jobid/events', h.exportEvents);
  rest.get('/pwa/download/:courseid/:jobid', h.download);
}

module.exports = { createHandlers, register };
