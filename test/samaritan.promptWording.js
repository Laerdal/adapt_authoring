var should = require('should');
var composer = require('../plugins/services/samaritan/ai/promptComposer');

function ctx() {
  return {
    course: { _id: 'c1', title: 'T' },
    selection: null,
    blockChildren: [],
    courseSubtree: {
      tree: [{ id: 'p1', title: 'P', articles: [{ id: 'a1', title: 'A', blocks: [{ id: 'b1', title: 'B', components: [{ id: 'x', type: 'text', title: 'Intro', bodyPreview: 'A cut sentence…' }] }] }] }],
      counts: { pages: 1, articles: 1, blocks: 1, components: 1 },
      truncated: false,
      objectivesComponent: null
    },
    availableComponentTypes: [],
    availableExtensions: [],
    referenceDocuments: []
  };
}

describe('samaritan prompt wording', function() {
  var text = composer.composeMessages(ctx(), 'Review the course').map(function(m) { return m.content; }).join('\n');

  it('tells the model to use Topic / Section / Content Group and plain component names', function() {
    text.should.match(/"page" is a Topic/);
    text.should.match(/"article" is a Section/);
    text.should.match(/"block" is a Content Group/);
    text.should.match(/never "MCQ"/);
  });

  it('says a preview ending in an ellipsis is not unfinished writing', function() {
    text.should.match(/ellipsis/);
    text.should.match(/Never say a section is truncated or incomplete unless you were shown its full text/);
  });

  it('labels the structure counts with the Studio names, keeping the technical ones in brackets', function() {
    text.should.match(/1 topics \(pages\), 1 sections \(articles\), 1 content groups \(blocks\)/);
  });
});
