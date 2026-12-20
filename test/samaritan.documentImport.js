var should = require('should');

var provider = require('../plugins/services/samaritan/ai/azureProvider');
var importer = require('../plugins/services/samaritan/reasoning/documentImport');
var documentReasoner = require('../plugins/services/samaritan/reasoning/documentReasoner');

var ALL = [
  { _id: 'ct-text', component: 'text' },
  { _id: 'ct-mcq', component: 'mcq' },
  { _id: 'ct-acc', component: 'accordion' },
  { _id: 'ct-chk', component: 'laerdal-checklist' },
  { _id: 'ct-mat', component: 'matching' },
  { _id: 'ct-ord', component: 'sentenceOrdering' },
  { _id: 'ct-gra', component: 'graphic' },
  { _id: 'ct-txi', component: 'textinput' },
  { _id: 'ct-med', component: 'laerdal-media' }
];

function context(types) {
  return {
    course: { _id: 'course-1', title: 'My course' },
    selection: null,
    blockChildren: [],
    courseSubtree: { tree: [{ id: 'page-1', title: 'My course', articles: [] }], counts: { pages: 1, articles: 0, blocks: 0, components: 0 }, truncated: false, objectivesComponent: null },
    availableComponentTypes: types || ALL,
    availableExtensions: [],
    referenceDocuments: [],
    provenance: [],
    sourceImages: [{ ref: 1, alt: 'Chart A' }]
  };
}

var run = function (text, styles) { return [{ type: 'text', text: text, styles: styles || {} }]; };
var h = function (level, text) { return { type: 'heading', props: { level: level }, content: run(text) }; };
var p = function (text, styles) { return { type: 'paragraph', content: run(text, styles) }; };

var BLOCKS = [
  h(1, 'Charts appendix'),
  h(2, 'Overview'),
  h(3, 'Why it matters'),
  p('First paragraph with '),
  { type: 'paragraph', content: [{ type: 'text', text: 'bold', styles: { bold: true } }, { type: 'link', href: 'https://example.com/a', content: run('a link') }] },
  { type: 'bulletListItem', content: run('one') },
  { type: 'bulletListItem', content: run('two') },
  { type: 'table', content: { rows: [{ cells: [run('A'), run('B')] }, { cells: [run('C'), { type: 'tableCell', content: run('D') }] }] } },
  { type: 'sbComponent', props: { kind: 'image', title: 'Chart', data: JSON.stringify({ image: { alt: 'Chart A', ref: 1 } }) } },
  { type: 'sbComponent', props: { kind: 'groupedContent', title: 'Terms', data: JSON.stringify({ items: [{ title: 'SLA', body: 'Service level' }, { title: 'RTO', body: 'Recovery time' }] }) } },
  { type: 'sbAssessment', props: { kind: 'mcq', title: '', data: JSON.stringify({ question: '<p>Which?</p>', options: [{ text: 'A', correct: true, feedback: 'yes' }, { text: 'B', correct: false }] }) } },
  { type: 'sbAssessment', props: { kind: 'reorder', title: 'Order', data: JSON.stringify({ question: '<p>Order these</p>', items: ['x', 'y', 'z'], shuffle: true }) } },
  { type: 'sbAssessment', props: { kind: 'textInput', title: '', data: JSON.stringify({ question: '<p>Name it</p>', answers: ['cat'], textInput: { placeholder: 'type' } }) } },
  h(2, 'Details'),
  p('Closing words.')
];

function textOf(html) { return importer.htmlToText(html); }

describe('samaritan document import', function () {
  describe('parseDocument', function () {
    it('maps H1/H2/H3 to topic/section/group and keeps every piece in order', function () {
      var r = importer.parseDocument(BLOCKS, { documentTitle: 'Doc' });
      r.topics.length.should.equal(1);
      r.topics[0].title.should.equal('Charts appendix');
      r.topics[0].sections.map(function (s) { return s.title; }).should.eql(['Overview', 'Details']);
      var group = r.topics[0].sections[0].groups[0];
      group.title.should.equal('Why it matters');
      group.components.map(function (u) { return u.kind; }).should.eql(['text', 'image', 'groupedContent', 'mcq', 'reorder', 'textInput']);
    });

    it('folds paragraphs, lists, tables and links into one text piece without losing text', function () {
      var text = importer.parseDocument(BLOCKS).units[0].body;
      text.should.containEql('<p>First paragraph with </p>');
      text.should.containEql('<b>bold</b><a href="https://example.com/a" target="_blank">a link</a>');
      text.should.containEql('<ul><li>one</li><li>two</li></ul>');
      text.should.containEql('<table><tr><td>A</td><td>B</td></tr><tr><td>C</td><td>D</td></tr></table>');
    });

    it('supplies the missing levels for a document with no headings', function () {
      var r = importer.parseDocument([p('Just text.'), { type: 'bulletListItem', content: run('item') }], { documentTitle: 'My file' });
      r.topics[0].title.should.equal('My file');
      r.topics[0].sections[0].title.should.equal('Overview');
      r.units.length.should.equal(1);
      textOf(r.units[0].body).should.equal('Just text. item');
    });

    it('replaces the importer\'s placeholder headings instead of showing "New Section"', function () {
      var r = importer.parseDocument([h(1, 'T'), h(2, 'New Section'), h(3, 'New Content'), p('text')]);
      r.topics[0].sections[0].title.should.equal('Overview');
      r.topics[0].sections[0].groups[0].title.should.equal('Overview');
    });

    it('drops only headings that have nothing under them, and counts them', function () {
      var r = importer.parseDocument([h(1, 'Empty topic'), h(1, 'Real'), h(2, 'Sec'), p('hi')]);
      r.topics.map(function (t) { return t.title; }).should.eql(['Real']);
      r.emptyHeadings.should.equal(1);
    });
  });

  describe('buildImportActions', function () {
    function build(types, blocks) {
      var parsed = importer.parseDocument(blocks || BLOCKS);
      return Object.assign({ parsed: parsed }, importer.buildImportActions({ requestId: 'r1', context: context(types), topics: parsed.topics }));
    }
    var components = function (b) { return b.actions.filter(function (a) { return a.actionType === 'ADD_COMPONENT'; }); };

    it('creates the first topic in the existing page and one block per component', function () {
      var b = build();
      b.actions.filter(function (a) { return a.actionType === 'CREATE_PAGE'; }).length.should.equal(0);
      b.actions[0].actionType.should.equal('CREATE_ARTICLE');
      b.actions[0].target.parentId.should.equal('page-1');
      components(b).length.should.equal(b.actions.filter(function (a) { return a.actionType === 'CREATE_BLOCK'; }).length);
    });

    it('builds each kind with the storyboard component and properties', function () {
      var c = components(build());
      var by = function (name) { return c.filter(function (a) { return a.parameters._component === name; }); };
      by('text').length.should.be.above(1);
      by('accordion')[0].parameters.properties._items.map(function (i) { return i.title; }).should.eql(['SLA', 'RTO']);
      var mcq = by('mcq')[0].parameters;
      mcq.title.should.equal('Check your understanding');
      mcq.body.should.equal('<p>Which?</p>');
      mcq.properties._items.map(function (i) { return i._shouldBeSelected; }).should.eql([true, false]);
      mcq.properties.instruction.should.equal('Select one option and then select Submit.');
      by('sentenceOrdering')[0].parameters.properties._items.map(function (i) { return i.sentence; }).should.eql(['x', 'y', 'z']);
      by('textinput')[0].parameters.properties._items[0]._answers.should.eql(['cat']);
      var pic = by('graphic')[0].parameters;
      pic.sourceImageRef.should.equal(1);
      pic.title.should.equal('Chart A');
      pic.displayTitle.should.equal('');
    });

    it('keeps a piece as text, with the reason, when its component is not installed', function () {
      var b = build(ALL.slice(0, 2));
      var text = components(b).map(function (a) { return a.parameters.title + '|' + textOf(a.parameters.body); }).join('\n');
      text.should.containEql('Terms');
      text.should.containEql('SLA: Service level');
      text.should.containEql('Order');
      b.counts.textFallbacks.should.be.above(2);
      b.notes.join(' ').should.containEql('is not installed here');
    });

    it('creates a new topic for every further H1', function () {
      var b = build(null, [h(1, 'One'), h(2, 'S'), p('a'), h(1, 'Two'), h(2, 'T'), p('b')]);
      var pages = b.actions.filter(function (a) { return a.actionType === 'CREATE_PAGE'; });
      pages.length.should.equal(1);
      pages[0].parameters.title.should.equal('Two');
    });

    it('puts no text of the file out of reach: every text piece is in some component body', function () {
      var b = build(ALL.slice(0, 2));
      var created = components(b).map(function (a) { return textOf(a.parameters.body); }).join(' ');
      ['First paragraph with', 'bold', 'a link', 'one', 'two', 'A B C D', 'Service level', 'Recovery time', 'Which?', 'Order these', 'x', 'Closing words.'].forEach(function (t) {
        created.should.containEql(t);
      });
    });

    it('leaves a picture the browser could not use out, and says nothing was lost as text', function () {
      var blocks = [h(1, 'T'), h(2, 'S'), { type: 'sbComponent', props: { kind: 'image', data: JSON.stringify({ image: { alt: 'big' } }) } }, p('after')];
      var b = build(null, blocks);
      b.skippedUnitIds.size.should.equal(1);
      components(b).length.should.equal(1);
    });
  });

  describe('applyArrangement', function () {
    function twoFaqs() {
      return importer.parseDocument([h(1, 'T'), h(2, 'FAQ'), h(3, 'Q1'), p('Answer one'), h(3, 'Q2'), p('Answer two'), h(2, 'Other'), p('x')]);
    }

    it('merges parallel text pieces into one accordion and keeps their text', function () {
      var r = twoFaqs();
      var ids = r.units.slice(0, 2).map(function (u) { return u.id; });
      var log = documentReasoner.applyArrangement(r.topics, r.units, { accordions: [{ title: 'FAQ', items: [{ unitId: ids[0], title: 'Q1' }, { unitId: ids[1], title: 'Q2' }] }] }, { allowAdditions: false, checks: false, assessment: false });
      log.accordions.should.equal(1);
      var b = importer.buildImportActions({ requestId: 'r', context: context(), topics: r.topics });
      var acc = b.actions.filter(function (a) { return a.parameters._component === 'accordion'; })[0];
      acc.parameters.properties._items.map(function (i) { return i.title + ':' + textOf(i.body); }).should.eql(['Q1:Answer one', 'Q2:Answer two']);
    });

    it('keeps the author\'s own heading of a piece when the accordion item gets a different title', function () {
      var r = importer.parseDocument([h(1, 'T'), h(2, 'S'), h(4, 'adapt-la - PASS'), p('detail one'), h(4, 'adapt-src - PASS'), p('detail two')]);
      var ids = r.units.map(function (u) { return u.id; });
      documentReasoner.applyArrangement(r.topics, r.units, { accordions: [{ items: [{ unitId: ids[0], title: 'Tenant A' }, { unitId: ids[1], title: 'Tenant B' }] }] }, { allowAdditions: false, checks: false, assessment: false });
      var b = importer.buildImportActions({ requestId: 'r', context: context(), topics: r.topics });
      var acc = b.actions.filter(function (a) { return a.parameters._component === 'accordion'; })[0];
      acc.parameters.properties._items.map(function (i) { return textOf(i.body); }).should.eql(['adapt-la - PASS detail one', 'adapt-src - PASS detail two']);
    });

    it('renames only headings that were supplied, never one the author wrote', function () {
      var r = importer.parseDocument([h(1, 'T'), h(2, 'Written section'), p('x'), { type: 'heading', props: { level: 2 }, content: run('New Section') }, p('y')]);
      var s = r.topics[0].sections;
      s[0].generated.should.equal(false);
      s[1].generated.should.equal(true);
      s[1].title.should.equal('Overview');
      var log = documentReasoner.applyArrangement(r.topics, r.units, { renames: [{ id: s[0].id, title: 'Mine now' }, { id: s[1].id, title: 'Better name' }] }, { allowAdditions: false, checks: false, assessment: false });
      log.renamed.should.equal(1);
      log.renames.should.eql([{ from: 'Overview', to: 'Better name' }]);
      s[0].title.should.equal('Written section');
    });

    it('ignores an accordion across sections, unknown ids and invented renames of the root topic', function () {
      var r = twoFaqs();
      var other = r.units[2].id;
      var log = documentReasoner.applyArrangement(r.topics, r.units, {
        accordions: [{ items: [{ unitId: r.units[0].id, title: 'a' }, { unitId: other, title: 'b' }] }, { items: [{ unitId: 'zz', title: 'a' }, { unitId: 'yy', title: 'b' }] }],
        renames: [{ id: r.topics[0].id, title: 'Hacked' }, { id: 'nope', title: 'x' }]
      }, { allowAdditions: false, checks: false, assessment: false });
      log.accordions.should.equal(0);
      log.renamed.should.equal(0);
      r.topics[0].title.should.equal('T');
    });

    it('adds extra sections only when additions are allowed, and marks them synthetic', function () {
      var args = { additions: [{ title: 'Extra', content: 'New fact.' }] };
      var a = twoFaqs();
      documentReasoner.applyArrangement(a.topics, a.units, args, { allowAdditions: false, checks: false, assessment: false }).additions.should.equal(0);
      var b = twoFaqs();
      documentReasoner.applyArrangement(b.topics, b.units, args, { allowAdditions: true, checks: false, assessment: false }).additions.should.equal(1);
      b.topics[0].sections[b.topics[0].sections.length - 1].synthetic.should.equal(true);
    });

    it('adds knowledge checks and a trailing assessment topic only when the settings ask for them', function () {
      var args = {
        knowledgeChecks: [{ sectionId: 'n2', mcq: { question: 'Q?', options: [{ text: 'a', correct: true }, { text: 'b', correct: false }] } }],
        assessmentQuestions: [{ question: 'Final?', options: [{ text: 'a', correct: true }, { text: 'b', correct: false }] }],
        assessmentLabel: 'Formal Assessment'
      };
      var off = twoFaqs();
      var none = documentReasoner.applyArrangement(off.topics, off.units, args, { allowAdditions: false, checks: false, assessment: false });
      (none.checks + none.assessment).should.equal(0);
      var on = twoFaqs();
      var log = documentReasoner.applyArrangement(on.topics, on.units, args, { allowAdditions: false, checks: true, assessment: true });
      log.checks.should.equal(1);
      log.assessment.should.equal(1);
      on.topics[on.topics.length - 1].title.should.equal('Formal Assessment');
    });
  });

  describe('reasonAboutDocument', function () {
    var realComplete = provider.complete;
    afterEach(function () { provider.complete = realComplete; });

    var input = function (strategy) { return { message: 'Create a course.\n\nInteractivity=minimal: none\n\nAssessment=none: none', requestId: 'r1', blocks: BLOCKS, strategy: strategy, fileName: 'appendix.docx' }; };

    it('imports the whole file even when the model returns nothing usable', async function () {
      provider.complete = async function () { return { toolCall: null, text: 'hello' }; };
      var r = await documentReasoner.reasonAboutDocument(context(), input('sources_only'));
      r.status.should.equal('PLAN_PROPOSED');
      r.importCoverage.missing.should.equal(0);
      r.importCoverage.placed.should.equal(r.importCoverage.pieces);
    });

    it('imports the file as it is when the model is down and the file is the only source', async function () {
      provider.complete = async function () { throw new Error('down'); };
      var r = await documentReasoner.reasonAboutDocument(context(), input('sources_only'));
      r.status.should.equal('PLAN_PROPOSED');
      r.intent.assumptions.join(' ').should.containEql('imported exactly as it is');
    });

    it('still imports the file, and says AI research was skipped, when the model is down', async function () {
      var calls = 0;
      provider.complete = async function () { calls += 1; throw new Error('down'); };
      var r = await documentReasoner.reasonAboutDocument(context(), input('sources_plus_research'));
      calls.should.equal(2); // one retry
      r.status.should.equal('PLAN_PROPOSED');
      r.intent.assumptions.join(' ').should.containEql('could not add its own content');
      r.importCoverage.missing.should.equal(0);
    });

    it('keeps the author\'s H3 headings when the model presents their groups as an accordion', async function () {
      var blocks = [h(1, 'My course'), h(2, 'Tenants'), h(3, 'tenant-a - PASS'), p('detail a'), h(3, 'tenant-b - PASS'), p('detail b')];
      provider.complete = async function () {
        // The model reads the listing and names the two text pieces; the headings are not its to drop.
        return { toolCall: { name: 'arrange_document', arguments: { reason: 'x', accordions: [{ title: 'Tenants', items: [{ unitId: 'u1', title: 'First' }, { unitId: 'u2', title: 'Second' }] }] } } };
      };
      var r = await documentReasoner.reasonAboutDocument(context(), { message: 'x', requestId: 'r', blocks: blocks, strategy: 'sources_only', fileName: 'f.docx' });
      var all = JSON.stringify(r.plan.actions.map(function (a) { return a.parameters; }));
      all.should.containEql('tenant-a - PASS');
      all.should.containEql('tenant-b - PASS');
      all.should.containEql('detail a');
      r.plan.actions.filter(function (a) { return a.parameters._component === 'accordion'; }).length.should.equal(1);
    });

    it('drops an arrangement that would lose text and imports the file as written', function () {
      var r = importer.parseDocument([h(1, 'T'), h(2, 'S'), p('keep me')]);
      var pieces = documentReasoner.collectAuthorText(r.topics, r.units);
      documentReasoner.findLostText(pieces, []).length.should.be.above(0);
      var b = importer.buildImportActions({ requestId: 'r', context: context(), topics: r.topics });
      documentReasoner.findLostText(pieces, b.actions).should.eql([]);
    });

    it('offers additions to the model only for sources + research', async function () {
      var offered = {};
      provider.complete = async function (req) { offered[req.tools[0].function.parameters.properties.additions ? 'research' : 'only'] = true; return { toolCall: null, text: '' }; };
      await documentReasoner.reasonAboutDocument(context(), input('sources_only'));
      await documentReasoner.reasonAboutDocument(context(), input('sources_plus_research'));
      offered.should.eql({ only: true, research: true });
    });

    it('only imports into a new, empty course', async function () {
      var c = context();
      c.courseSubtree.counts.components = 2;
      var r = await documentReasoner.reasonAboutDocument(c, input('sources_only'));
      r.status.should.equal('DECLINED');
    });
  });
});
