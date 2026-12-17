const assert = require('assert');
const { createLoader } = require('./pwa.loader');

const COURSE_ID = '0123456789abcdef01234567';

function fakeRes() {
  const res = {
    statusCode: 200,
    body: undefined,
    headers: {},
    written: [],
    status(code) { res.statusCode = code; return res; },
    json(body) { res.body = body; return res; },
    set(h) { Object.assign(res.headers, h); return res; },
    flushHeaders() { res.flushed = true; },
    write(chunk) { res.written.push(chunk); return true; },
    end() { res.writableEnded = true; },
    download(file, name) { res.downloaded = { file, name }; }
  };
  return res;
}

describe('pwa routes (access control)', function () {
  let calls;
  let user;
  let allow;
  let jobRunnerCalls;
  let handlers;
  let registered;

  beforeEach(function () {
    calls = [];
    jobRunnerCalls = [];
    user = { _id: 'u1', tenant: { _id: 't1' } };
    allow = { error: null, allowed: true };
    const fakeJobRunner = {
      locks: new Map(),
      isValidCourseId: createLoader()('jobRunner').isValidCourseId,
      runJob: async (o) => {
        jobRunnerCalls.push(o);
        if (o.progress) o.progress({ step: 'publish', message: 'Building' });
        return { jobId: '11111111-1111-1111-1111-111111111111', status: 'completed', report: { courseId: o.courseId }, zipFile: 'x.zip', zipBytes: 3 };
      },
      getJobZip: (courseId, jobId) => (jobId === 'good' ? '/tmp/good.zip' : null)
    };
    const loader = createLoader({
      './jobRunner': fakeJobRunner
    });
    const routes = loader('routes');
    handlers = routes.createHandlers({
      getCurrentUser: () => user,
      hasCoursePermission: (action, userId, tenantId, item, cb) => {
        calls.push({ action, userId, tenantId, item });
        cb(allow.error, allow.allowed);
      },
      jobRunner: fakeJobRunner,
      logger: { log() {} }
    });
    registered = [];
    routes.register({ get: (route, fn) => registered.push([route, fn]) }, handlers);
  });

  it('registers the three routes through lib/rest', function () {
    assert.deepStrictEqual(JSON.parse(JSON.stringify(registered.map(r => r[0]))), [
      '/pwa/analyze/:courseid', '/pwa/export/:courseid', '/pwa/download/:courseid/:jobid'
    ]);
  });

  it('rejects unauthenticated requests before touching the course', async function () {
    user = false;
    const res = fakeRes();
    await handlers.analyze({ params: { courseid: COURSE_ID } }, res);
    assert.strictEqual(res.statusCode, 403);
    assert.strictEqual(res.body.code, 'not-authenticated');
    assert.strictEqual(calls.length, 0);
    assert.strictEqual(jobRunnerCalls.length, 0);
  });

  it('rejects malformed course ids', async function () {
    const res = fakeRes();
    await handlers.analyze({ params: { courseid: '../../etc' } }, res);
    assert.strictEqual(res.statusCode, 400);
    assert.strictEqual(jobRunnerCalls.length, 0);
  });

  it('checks tenant/course access with the user tenant and refuses without it (403) or when missing (404)', async function () {
    allow = { error: null, allowed: false };
    let res = fakeRes();
    await handlers.exportCourse({ params: { courseid: COURSE_ID } }, res);
    assert.strictEqual(res.statusCode, 403);
    assert.strictEqual(res.flushed, undefined, 'no event stream is opened for a denied request');
    assert.deepStrictEqual(JSON.parse(JSON.stringify(calls[0])), { action: 'update', userId: 'u1', tenantId: 't1', item: { _id: COURSE_ID } });

    allow = { error: new Error(`Course ${COURSE_ID} not found`) };
    res = fakeRes();
    await handlers.analyze({ params: { courseid: COURSE_ID } }, res);
    assert.strictEqual(res.statusCode, 404);
    assert.strictEqual(jobRunnerCalls.length, 0);
  });

  it('analyze returns the report as JSON for an authorised user', async function () {
    const res = fakeRes();
    await handlers.analyze({ params: { courseid: COURSE_ID } }, res);
    assert.strictEqual(res.body.courseId, COURSE_ID);
    assert.strictEqual(jobRunnerCalls[0].tenantId, 't1');
    assert.strictEqual(jobRunnerCalls[0].mode, 'analyze');
  });

  it('export streams progress then a final result event with the download URL', async function () {
    const res = fakeRes();
    await handlers.exportCourse({ params: { courseid: COURSE_ID } }, res);
    assert.strictEqual(res.headers['Content-Type'], 'text/event-stream');
    const text = res.written.join('');
    assert(text.includes('event: progress'));
    assert(text.includes('event: result'));
    assert(text.includes(`/api/pwa/download/${COURSE_ID}/11111111-1111-1111-1111-111111111111`));
    assert(res.writableEnded);
  });

  it('export answers 409 (not a stream) while a job is already running', async function () {
    handlers = createLoader()('routes').createHandlers({
      getCurrentUser: () => user,
      hasCoursePermission: (a, u, t, i, cb) => cb(null, true),
      jobRunner: { locks: new Map([[COURSE_ID, 'x']]), isValidCourseId: () => true },
      logger: { log() {} }
    });
    const res = fakeRes();
    await handlers.exportCourse({ params: { courseid: COURSE_ID } }, res);
    assert.strictEqual(res.statusCode, 409);
    assert.strictEqual(res.flushed, undefined);
  });

  it('download is access checked and only serves known job zips', async function () {
    let res = fakeRes();
    await handlers.download({ params: { courseid: COURSE_ID, jobid: '../../x' } }, res);
    assert.strictEqual(res.statusCode, 404);
    res = fakeRes();
    await handlers.download({ params: { courseid: COURSE_ID, jobid: 'good' } }, res);
    assert.strictEqual(res.downloaded.file, '/tmp/good.zip');
    assert.strictEqual(res.downloaded.name, `pwa-${COURSE_ID}.zip`);
    allow = { error: null, allowed: false };
    res = fakeRes();
    await handlers.download({ params: { courseid: COURSE_ID, jobid: 'good' } }, res);
    assert.strictEqual(res.statusCode, 403);
    assert.strictEqual(res.downloaded, undefined);
  });
});
