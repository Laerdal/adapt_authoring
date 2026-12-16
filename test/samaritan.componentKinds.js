var should = require('should');

var provider = require('../plugins/services/samaritan/ai/azureProvider');
var reasoner = require('../plugins/services/samaritan/reasoning/reasoner');
var kinds = require('../plugins/services/samaritan/reasoning/componentKinds');
var tools = require('../plugins/services/samaritan/ai/tools');

var ALL = [
  { _id: 'ct-text', component: 'text' },
  { _id: 'ct-mcq', component: 'mcq' },
  { _id: 'ct-acc', component: 'accordion' },
  { _id: 'ct-chk', component: 'laerdal-checklist' },
  { _id: 'ct-mat', component: 'matching' },
  { _id: 'ct-ord', component: 'sentenceOrdering' },
  { _id: 'ct-gra', component: 'graphic' }
];
var BASIC = ALL.slice(0, 2);
var PICS = [{ ref: 1, alt: 'Chart A' }, { ref: 2, alt: '' }, { ref: 3, alt: 'Chart C' }];

function context(courseType, types, sourceImages) {
  return {
    course: { _id: 'course-1', title: 'T' },
    selection: null,
    blockChildren: [],
    courseSubtree: { tree: [], counts: { pages: 1, articles: 0, blocks: 0, components: 0 }, truncated: false, objectivesComponent: null },
    availableComponentTypes: types || ALL,
    availableExtensions: [],
    referenceDocuments: [],
    provenance: [],
    courseType: courseType,
    sourceImages: sourceImages
  };
}

var accordion = { kind: 'accordion', items: [{ title: 'Step 1', body: 'Wet hands' }, { title: 'Step 2', body: 'Apply soap' }] };

var originalComplete = provider.complete;
function mockOutline(articles) {
  provider.complete = function() {
    return Promise.resolve({ toolCall: { name: 'propose_course_outline', arguments: { title: 'C', objectives: ['o'], assumptions: ['a'], articles: articles, reason: 'r', confidence: 'high' } }, text: null });
  };
}
function adds(r) { return r.plan.actions.filter(function(a) { return a.actionType === 'ADD_COMPONENT'; }); }

describe('samaritan component kinds', function() {
  afterEach(function() { provider.complete = originalComplete; });

  describe('which kinds a course type allows', function() {
    it('follows the course type and what is installed', function() {
      kinds.allowedKinds('knowledge', ALL).should.eql(['accordion']);
      kinds.allowedKinds('skills', ALL).should.eql(['accordion', 'checklist']);
      kinds.allowedKinds('compliance', ALL).should.eql(['matching', 'ordering']);
      kinds.allowedKinds('knowledge', BASIC).should.eql([]);
      kinds.allowedKinds(undefined, ALL).should.eql([]);
    });

    it('only offers the component field in the tool when something is allowed', function() {
      var find = function(ctx) { return tools.buildTools(ctx).filter(function(d) { return d.function.name === 'propose_course_outline'; })[0]; };
      var withKinds = find(context('skills')).function.parameters.properties.articles.items.properties;
      withKinds.component.properties.kind.enum.should.eql(['accordion', 'checklist']);
      should.not.exist(find(context('knowledge', BASIC)).function.parameters.properties.articles.items.properties.component);
    });
  });

  describe('builders match the storyboard Adapt data', function() {
    it('accordion: items with title, HTML body and an empty graphic', function() {
      var r = kinds.buildSectionComponent(accordion, 'knowledge', ALL, 'Hand washing');
      r.type.component.should.equal('accordion');
      r.properties._items[0].should.eql({ title: 'Step 1', body: '<p>Wet hands</p>', _graphic: { alt: '', src: '', attribution: '' } });
    });

    it('checklist: items, _selectable = number correct, interaction flags', function() {
      var r = kinds.buildSectionComponent({ kind: 'checklist', question: 'Tick the steps', options: [{ text: 'A', correct: true }, { text: 'B', correct: false }, { text: 'C', correct: true }] }, 'skills', ALL, 'T');
      r.properties._selectable.should.equal(2);
      r.properties._items[0].should.eql({ text: 'A', altText: 'A', _shouldBeSelected: true, feedback: '' });
      r.properties._recordInteraction.should.equal(true);
    });

    it('matching and ordering use the storyboard item shapes', function() {
      var pair = function(p, a, b) { return { prompt: p, options: [{ text: a, correct: true }, { text: b, correct: false }] }; };
      var m = kinds.buildSectionComponent({ kind: 'matching', pairs: [pair('P1', 'x', 'y'), pair('P2', 'z', 'w')] }, 'compliance', ALL, 'T');
      m.properties._items[0].should.eql({ text: 'P1', _options: [{ text: 'x', _isCorrect: true, _score: 0 }, { text: 'y', _isCorrect: false, _score: 0 }] });
      var o = kinds.buildSectionComponent({ kind: 'ordering', steps: ['a', 'b', 'c'] }, 'compliance', ALL, 'T');
      o.properties._items.should.eql([{ sentence: 'a', position: 1 }, { sentence: 'b', position: 2 }, { sentence: 'c', position: 3 }]);
    });
  });

  describe('falling back to text', function() {
    it('says why: not allowed, not installed, or incomplete', function() {
      kinds.buildSectionComponent({ kind: 'matching' }, 'knowledge', ALL, 'S').fallback.should.match(/not used for this course type/);
      kinds.buildSectionComponent(accordion, 'knowledge', BASIC, 'S').fallback.should.match(/not installed/);
      kinds.buildSectionComponent({ kind: 'accordion', items: [{ title: 'only', body: 'one' }] }, 'knowledge', ALL, 'S').fallback.should.match(/incomplete/);
      should.not.exist(kinds.buildSectionComponent(undefined, 'knowledge', ALL, 'S'));
    });
  });

  describe('in a proposed course outline', function() {
    it('adds the chosen component after the text, in the same block', function() {
      mockOutline([{ title: 'Washing', content: 'Wash hands.', component: accordion }]);
      return reasoner.reason(context('knowledge'), { message: 'go', requestId: 'r' }).then(function(r) {
        var a = adds(r);
        a.map(function(x) { return x.parameters._component; }).should.eql(['text', 'accordion']);
        a[1].parameters.properties._items.length.should.equal(2);
        a[1].dependsOn.should.eql(a[0].dependsOn);
      });
    });

    it('keeps plain text and explains when the kind cannot be used', function() {
      mockOutline([{ title: 'Washing', content: 'Wash hands.', component: { kind: 'matching' } }]);
      return reasoner.reason(context('knowledge'), { message: 'go', requestId: 'r' }).then(function(r) {
        adds(r).length.should.equal(1);
        adds(r)[0].reason.should.match(/not used for this course type/);
      });
    });

    it('behaves exactly as before when the model chooses nothing', function() {
      mockOutline([{ title: 'Washing', content: 'Wash hands.' }]);
      return reasoner.reason(context(undefined), { message: 'go', requestId: 'r' }).then(function(r) {
        adds(r).length.should.equal(1);
      });
    });
  });

  describe('pictures from the attached file', function() {
    it('offers the model only the numbered pictures it was given', function() {
      var find = function(ctx) { return tools.buildTools(ctx).filter(function(d) { return d.function.name === 'propose_course_outline'; })[0]; };
      var images = find(context(undefined, ALL, PICS)).function.parameters.properties.articles.items.properties.images;
      images.items.enum.should.eql([1, 2, 3]);
      images.description.should.match(/Image 1 \(Chart A\)/);
      should.not.exist(find(context(undefined, ALL)).function.parameters.properties.articles.items.properties.images);
    });

    it('adds an empty Graphic per chosen picture, in the same block, carrying its number', function() {
      mockOutline([{ title: 'Charts', content: 'See the charts.', images: [1, 3] }]);
      return reasoner.reason(context(undefined, ALL, PICS), { message: 'go', requestId: 'r' }).then(function(r) {
        var a = adds(r);
        a.map(function(x) { return x.parameters._component; }).should.eql(['text', 'graphic', 'graphic']);
        a[1].parameters.sourceImageRef.should.equal(1);
        a[2].parameters.sourceImageRef.should.equal(3);
        a[1].parameters.properties._graphic.should.eql({ alt: 'Chart A', src: '', large: '', small: '', attribution: '' });
        a[1].dependsOn.should.eql(a[0].dependsOn);
      });
    });

    it('ignores a picture number it was not offered and never uses one picture twice', function() {
      mockOutline([{ title: 'A', content: 'x', images: [1, 9] }, { title: 'B', content: 'y', images: [1, 2] }]);
      return reasoner.reason(context(undefined, ALL, PICS), { message: 'go', requestId: 'r' }).then(function(r) {
        adds(r).filter(function(x) { return x.parameters.sourceImageRef; }).map(function(x) { return x.parameters.sourceImageRef; }).should.eql([1, 2]);
      });
    });

    it('keeps plain text and says so when the image component is not installed', function() {
      mockOutline([{ title: 'Charts', content: 'See the charts.', images: [1] }]);
      return reasoner.reason(context(undefined, BASIC, PICS), { message: 'go', requestId: 'r' }).then(function(r) {
        adds(r).length.should.equal(1);
        adds(r)[0].reason.should.match(/image component is not installed/);
      });
    });
  });
});
