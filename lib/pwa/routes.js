// REST handlers for the PWA export.
//   GET /api/pwa/analyze/:courseid           dry run -> JSON report
//   GET /api/pwa/export/:courseid            SSE progress, final `result` event
//   GET /api/pwa/download/:courseid/:jobid   the finished zip
//
// permissions.ignoreRoute() only bypasses the generic policy check, so every handler does its own
// authentication + tenant/course authorisation via helpers.hasCoursePermission (which also refuses
// cross-tenant access).
const EventStream = require('./eventStream');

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

  async function analyze(req, res) {
    const user = await authorise(req, res, 'update');
    if (!user) return;
    try {
      const { report } = await jobRunner.runJob({ courseId: req.params.courseid, tenantId: user.tenant._id, mode: 'analyze' });
      res.json(report);
    } catch (error) {
      failure(res, error);
    }
  }

  async function exportCourse(req, res) {
    const user = await authorise(req, res, 'update');
    if (!user) return;
    const courseId = req.params.courseid;
    if (jobRunner.locks.has(courseId)) {
      return sendJsonError(res, 409, 'PWA_LOCKED', 'A PWA job is already running for this course');
    }
    const stream = new EventStream(res);
    try {
      const out = await jobRunner.runJob({
        courseId,
        tenantId: user.tenant._id,
        mode: 'export',
        progress: (event) => {
          if (event.step === 'rewrite' && /^rewrite /.test(event.message)) {
            return deps.logger.log('debug', `PWA ${courseId}: ${event.message}`); // each rewrite is logged, not streamed
          }
          stream.progress(event);
        }
      });
      stream.result({
        jobId: out.jobId,
        status: out.status,
        downloadUrl: out.zipFile ? `/api/pwa/download/${courseId}/${out.jobId}` : null,
        zipBytes: out.zipBytes || 0,
        report: out.report
      });
    } catch (error) {
      deps.logger.log('error', 'PWA export failed: ' + error.message, error);
      stream.error(error.message);
    }
    stream.end();
  }

  async function download(req, res) {
    const user = await authorise(req, res, 'read');
    if (!user) return;
    const file = jobRunner.getJobZip(req.params.courseid, req.params.jobid);
    if (!file) return sendJsonError(res, 404, 'not-found', 'Export not found');
    res.download(file, `pwa-${req.params.courseid}.zip`);
  }

  return { analyze, exportCourse, download };
}

function register(rest, handlers) {
  const h = handlers || createHandlers();
  rest.get('/pwa/analyze/:courseid', h.analyze);
  rest.get('/pwa/export/:courseid', h.exportCourse);
  rest.get('/pwa/download/:courseid/:jobid', h.download);
}

module.exports = { createHandlers, register };
