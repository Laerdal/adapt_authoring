/**
 * Regression guard for ADAPT-3854.
 *
 * /studio/ensure runs on every Studio course open and every save. Its shell
 * fingerprint must NOT assemble the whole content tree (getCourseJSON): that was
 * silently reverted once (454c138a) and congested the event loop on DocDB.
 * Pure source-level test - needs no DB or running app.
 */
const fs = require('fs');
const path = require('path');
const should = require('should');

const read = rel => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

// Body of `function name(...) { ... }` by brace matching.
function functionBody(src, name) {
  const start = src.indexOf('function ' + name + '(');
  start.should.be.above(-1, name + ' not found');
  let i = src.indexOf('{', start), depth = 0;
  for (let j = i; j < src.length; j++) {
    if (src[j] === '{') depth++;
    else if (src[j] === '}' && --depth === 0) return src.slice(i, j + 1);
  }
  throw new Error('unbalanced braces in ' + name);
}

describe('Studio ensure fingerprint (ADAPT-3854)', function () {
  const studio = read('routes/studio/index.js');

  it('computeFingerprint does not assemble the full course', function () {
    const body = functionBody(studio, 'computeFingerprint');
    body.should.not.match(/getCourseJSON\s*\(/);
    body.should.match(/getCourseFingerprintJSON\s*\(/);
  });

  it('the ensure handler does not pre-assemble the course or drop the live cache unconditionally', function () {
    const start = studio.indexOf("server.post('/studio/ensure/");
    start.should.be.above(-1);
    const handler = studio.slice(start, studio.indexOf('/* ----', start));
    handler.should.not.match(/getSanitizedCourse\s*\(/);
    handler.should.not.match(/^\s*liveCache\.delete/m);
  });

  it('ensure restores a cached shell for a course that has no build folder yet', function () {
    const start = studio.indexOf("server.post('/studio/ensure/");
    start.should.be.above(-1);
    const handler = studio.slice(start, studio.indexOf('/* ----', start));
    // A new or duplicated course never has a build folder; requiring one forced a grunt build per new course.
    handler.should.not.match(/existsSync\(buildRoot\)/);
    handler.should.match(/restoreShell\(/);
  });

  it('the shell fingerprint includes plugin VERSIONS, not just names', function () {
    const body = functionBody(studio, 'computeFingerprint');
    body.should.match(/pluginVersions/);
    body.should.match(/withVersions\(/);
    const out = read('lib/outputmanager.js');
    out.should.match(/function getPluginVersions\(/);
    out.slice(out.indexOf('getCourseFingerprintJSON = function')).should.match(/getPluginVersions\(cb\)/);
  });

  it('plugin versions are looked up by real plugin NAME (config._enabledExtensions is keyed by a short key)', function () {
    const { OutputPlugin } = require('../lib/outputmanager');
    const names = OutputPlugin.prototype.enabledPluginNames;
    // how config._enabledExtensions is really stored (verified on dev): short key -> { name, version }
    names({ trickle: { name: 'adapt-contrib-trickle', version: '4.1.0' }, 'cdn-config': { name: 'adapt-cdn-config' } })
      .should.eql(['adapt-cdn-config', 'adapt-contrib-trickle']);
    names([{ name: 'adapt-contrib-text' }, { name: 'adapt-contrib-mcq' }]).should.eql(['adapt-contrib-mcq', 'adapt-contrib-text']);
    names(['b', 'a']).should.eql(['a', 'b']);
    names({ orphan: null }).should.eql(['orphan']);
    names(undefined).should.eql([]);
    // and the fingerprint must use it for BOTH components and extensions (the short keys made versions '@?')
    const body = functionBody(studio, 'computeFingerprint');
    body.should.match(/plugin\.enabledPluginNames\(cfg\._enabledExtensions\)/);
    body.should.match(/plugin\.enabledPluginNames\(cfg\._enabledComponents\)/);
    body.should.not.match(/sortedNames\(cfg\._enabled(Extensions|Components)\)/);
  });

  it('the fingerprint assembler fetches only config + course', function () {
    const out = read('lib/outputmanager.js');
    const body = out.slice(out.indexOf('getCourseFingerprintJSON = function'));
    const fn = body.slice(0, body.indexOf('\n};') + 3);
    fn.should.match(/getConfigJson\(/);
    fn.should.match(/getContentJson\('course'/);
    fn.should.not.match(/CourseCollections/);
  });
});
