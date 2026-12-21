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

  describe('exportResults-era shape: nested settings are hoisted exactly like the live JSON', function () {
    // Real dev data showed the live path hoists _extensions/themeSettings/menuSettings to the top level
    // (flattenNestedObjects) BEFORE sanitizeCourseJSON. The nodes path must do the same via the SAME function.
    const withExtensions = () => ({
      _id: 'k9', _component: 'mcq', title: 'T', _answerSpecificFeedback: undefined,
      _extensions: { _answerSpecificFeedback: { _isEnabled: true }, _other: { x: 1 } },
      themeSettings: { _bg: 'red' },
      properties: { _canShowFeedback: true }
    });

    it('live pipeline (flatten -> sanitize) and node pipeline (flatten -> toCanvasNode) give the same node', function (done) {
      const liveRaw = clone(raw);
      liveRaw.component = [canvasNode.flattenNestedObjects(withExtensions())];
      OutputPlugin.prototype.sanitizeCourseJSON.call({ generateIncludesForConfig: (c, cb) => cb(null, []) }, 'preview', liveRaw, (err, full) => {
        should.not.exist(err);
        const node = canvasNode.toCanvasNode('component', canvasNode.flattenNestedObjects(withExtensions()), COURSE);
        node.should.eql(full.component[0]);
        node.should.not.have.property('_extensions');
        node.should.not.have.property('themeSettings');
        node._answerSpecificFeedback.should.eql({ _isEnabled: true });
        node._canShowFeedback.should.equal(true);
        done();
      });
    });

    it('flattenNestedObjects never overwrites an existing top-level value', function () {
      const doc = canvasNode.flattenNestedObjects({ _x: 'keep', _extensions: { _x: 'lose', _y: 'gain' } });
      doc._x.should.equal('keep');
      doc._y.should.equal('gain');
    });
  });

  describe('route contract (source level)', function () {
    const studio = read('routes/studio/index.js');
    const start = studio.indexOf("server.get('/studio/:tenant/:course/nodes'");
    const handler = studio.slice(start, studio.indexOf('// PERF-GUARD:END studio-nodes', start));
    const output = read('lib/outputmanager.js');
    const assembler = output.slice(output.indexOf('getCourseNodesJSON = function'), output.indexOf('PERF-GUARD:END studio-nodes-assembler'));

    it('is registered before the greedy /studio/:tenant/:course/* route', function () {
      start.should.be.above(-1);
      start.should.be.below(studio.indexOf("server.get('/studio/:tenant/:course/*'"));
    });

    it('delegates to the shared pipeline and NEVER reads the live-JSON cache: it must return what the preceding write stored', function () {
      handler.should.match(/getCourseNodesJSON\(/);
      handler.should.not.match(/getSanitizedCourse|liveCache|getCourseJSON|db\.retrieve/);
      assembler.should.match(/getContentJson\(type, courseId, db,/);
      assembler.should.match(/canvasNode\.toCanvasNode\(/);
      assembler.should.not.match(/liveCache|getSanitizedCourse|getCourseJSON/);
    });

    it('answers 401 without a session and 403 without permission (real statuses, not a 500)', function () {
      handler.should.match(/!user\) return res\.status\(401\)/);
      handler.should.match(/hasCoursePermission\('\*'/);
      handler.should.match(/status\(403\)/);
    });

    it('is scoped to the course: getContentJson narrows by _courseId AND the requested ids', function () {
      const getContentJson = output.slice(output.indexOf('function getContentJson('), output.indexOf('var flattenNestedObjects'));
      getContentJson.should.match(/var criteria = \{ _courseId: courseId \}/);
      getContentJson.should.match(/criteria\._id = \{ \$in: ids \}/);
    });

    it('validates the course id and bounds the ids', function () {
      handler.should.match(/HEX24\.test\(courseId\)/);
      handler.should.match(/ids\.every\(id => HEX24\.test\(id\)\)/);
      studio.should.match(/MAX_NODE_IDS = 100/);
    });
  });
});
