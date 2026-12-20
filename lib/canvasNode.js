// LICENCE https://github.com/adaptlearning/adapt_authoring/blob/master/LICENSE
/**
 * The per-document transforms that turn an authoring DB document into the JSON the Adapt framework loads.
 *
 * ONE implementation, two consumers, so they cannot drift:
 *  - OutputPlugin.sanitizeCourseJSON (preview / publish / Studio live JSON) - lib/outputmanager.js
 *  - GET /studio/:tenant/:course/nodes (model-first canvas patches)         - routes/studio/index.js
 * test/studio.canvasNodes.js asserts the two paths give identical results.
 * See docs/studio-model-first-canvas-design.md.
 */

// PERF-GUARD:BEGIN canvas-node-transform | ARCHITECT-OWNED: see .github/PERFORMANCE-GUARD.md before changing this block
// The framework wants a component's `properties.*` at the top level, and no `properties` key.
function flattenComponentProperties(doc) {
  if (!Object.prototype.hasOwnProperty.call(doc, 'properties')) return doc;
  // `properties: null` must stay a no-op (the original for-in loop tolerated it).
  Object.keys(doc.properties || {}).forEach(function(key) {
    if (Object.prototype.hasOwnProperty.call(doc.properties, key)) doc[key] = doc.properties[key];
  });
  delete doc.properties;
  return doc;
}

// A top-level content object's parent is the course; the framework addresses the course as 'course'.
function reparentToCourse(doc, courseId) {
  if (doc._parentId && doc._parentId.toString() == courseId) doc._parentId = 'course';
  return doc;
}

// Returns a transformed COPY (callers keep their DB document untouched).
// NB: a block's position-based `_trackingId` needs the whole block list, so it is added by
// sanitizeCourseJSON only and is deliberately absent here.
function toCanvasNode(type, doc, courseId) {
  var node = JSON.parse(JSON.stringify(doc));
  if (type === 'component') flattenComponentProperties(node);
  if (type === 'contentobject') reparentToCourse(node, courseId);
  return node;
}

// Asset references in authored content point at `course/assets/<file>`; the built course serves them per language.
function rewriteAssetPaths(json, lang) {
  return lang ? json.split('course/assets/').join('course/' + lang + '/assets/') : json;
}

module.exports = { flattenComponentProperties, reparentToCourse, toCanvasNode, rewriteAssetPaths };
// PERF-GUARD:END canvas-node-transform
