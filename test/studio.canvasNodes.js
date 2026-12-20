/**
 * Model-first canvas: GET /studio/:tenant/:course/nodes (docs/studio-model-first-canvas-design.md).
 *
 * 1. PARITY - a node produced for the canvas patch must equal the same node in the full live course JSON
 *    (sanitizeCourseJSON). Both use lib/canvasNode.js; this fails if anyone re-inlines or changes one side.
 * 2. FRESHNESS / SAFETY contract of the route, asserted on source (no DB or running app needed).
 */
const fs = require('fs');
const path = require('path');
const should = require('should');
const canvasNode = require('../lib/canvasNode');
const { OutputPlugin } = require('../lib/outputmanager');

const COURSE = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const clone = o => JSON.parse(JSON.stringify(o));
const read = rel => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

const raw = {
  course: [{ _id: COURSE, title: 'Course' }],
  config: [{ _courseId: COURSE, _defaultLanguage: 'en', _theme: 'adapt-contrib-vanilla' }],
  contentobject: [
    { _id: 'c1', _type: 'page', _parentId: COURSE, title: 'Top page' },
    { _id: 'c2', _type: 'page', _parentId: 'c1', title: 'Nested' }
  ],
  article: [{ _id: 'a1', _parentId: 'c1', title: 'Article' }],
  block: [{ _id: 'b1', _parentId: 'a1' }, { _id: 'b2', _parentId: 'a1' }],
  component: [
    { _id: 'k1', _component: 'text', body: '<p><img src="course/assets/a.png"></p>', properties: { _isOptional: true, instruction: 'i' } },
    { _id: 'k2', _component: 'mcq', title: 'Plain, no properties' }
  ]
};

function sanitize(done) {
  // generateIncludesForConfig needs the plugin DB; parity of the per-document transforms does not.
  const stub = { generateIncludesForConfig: (config, cb) => cb(null, []) };
  OutputPlugin.prototype.sanitizeCourseJSON.call(stub, 'preview', clone(raw), done);
}

describe('Studio canvas nodes (model-first canvas)', function () {
  describe('parity with the full live course JSON', function () {
    ['component', 'contentobject', 'article'].forEach(type => {
      it(`${type}: per-node transform equals sanitizeCourseJSON`, function (done) {
        sanitize((err, full) => {
          should.not.exist(err);
          raw[type].forEach((doc, i) => canvasNode.toCanvasNode(type, doc, COURSE).should.eql(full[type][i]));
          done();
        });
      });
    });

    it('block: equal except the position-based _trackingId (needs the whole list; deliberately absent per node)', function (done) {
      sanitize((err, full) => {
        should.not.exist(err);
        raw.block.forEach((doc, i) => {
          const expected = clone(full.block[i]);
          expected.should.have.property('_trackingId');
          delete expected._trackingId;
          canvasNode.toCanvasNode('block', doc, COURSE).should.eql(expected);
        });
        done();
      });
    });

    it('does not mutate the DB document it is given', function () {
      const doc = clone(raw.component[0]);
      canvasNode.toCanvasNode('component', doc, COURSE);
      doc.should.eql(raw.component[0]);
    });

    it('flattens component properties and re-parents top-level content objects only', function () {
      const k1 = canvasNode.toCanvasNode('component', raw.component[0], COURSE);
      k1.should.not.have.property('properties');
      k1._isOptional.should.equal(true);
      canvasNode.toCanvasNode('contentobject', raw.contentobject[0], COURSE)._parentId.should.equal('course');
      canvasNode.toCanvasNode('contentobject', raw.contentobject[1], COURSE)._parentId.should.equal('c1');
    });

    it('rewrites asset paths per language, the same way the live data files do', function () {
      const json = JSON.stringify(canvasNode.toCanvasNode('component', raw.component[0], COURSE));
      canvasNode.rewriteAssetPaths(json, 'en').should.containEql('course/en/assets/a.png');
      canvasNode.rewriteAssetPaths(json, undefined).should.containEql('course/assets/a.png');
      read('routes/studio/index.js').should.match(/canvasNode\.rewriteAssetPaths\(JSON\.stringify\(payload\)/);
    });
  });

  describe('route contract (source level)', function () {
    const studio = read('routes/studio/index.js');
    const start = studio.indexOf("server.get('/studio/:tenant/:course/nodes'");
    const handler = studio.slice(start, studio.indexOf('/* ----', start));

    it('is registered before the greedy /studio/:tenant/:course/* route', function () {
      start.should.be.above(-1);
      start.should.be.below(studio.indexOf("server.get('/studio/:tenant/:course/*'"));
    });

    it('NEVER reads the live-JSON cache: it must return what the preceding write stored', function () {
      handler.should.not.match(/getSanitizedCourse|liveCache|getCourseJSON/);
      handler.should.match(/db\.retrieve\(type,/);
    });

    it('enforces the studio gate, the course permission and the course scope', function () {
      handler.should.match(/StudioPermissionError/);
      handler.should.match(/hasCoursePermission\('\*'/);
      handler.should.match(/_courseId: courseId, _id: \{ \$in: ids \}/);
    });

    it('validates and bounds the ids', function () {
      handler.should.match(/\^\[0-9a-f\]\{24\}\$/);
      studio.should.match(/MAX_NODE_IDS = 100/);
    });
  });
});
