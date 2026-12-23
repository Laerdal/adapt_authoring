// ADAPT-3976: exported Storyboards must re-import with every card's original
// type (Word via hidden card markers, PDF via the blocks embedded in the file),
// and media links in exports must be absolute, clickable URLs.

var should = require('should');
var convert = require('../plugins/content/storyboard/utils/documentConvert');

var blocks = [
  { id: 't', type: 'heading', props: { level: 1 }, content: 'Topic' },
  { id: 's', type: 'heading', props: { level: 2 }, content: 'Section' },
  { id: 'g', type: 'heading', props: { level: 3 }, content: 'Group' },
  { id: 'a', type: 'sbComponent', props: { kind: 'text', title: 'Hello', data: JSON.stringify({ showTitle: true, description: '<p>Body</p>' }) } },
  { id: 'b', type: 'sbComponent', props: { kind: 'laerdalForm', title: 'Form from the Storyboard', data: JSON.stringify({ fields: [{ control: 'Checkbox', label: 'Agree', placeholder: 'I agree' }] }) } },
  { id: 'v', type: 'sbComponent', props: { kind: 'video', title: 'Vid', data: JSON.stringify({ media: { asset: { link: 'https://example.com/a.mp4', external: true }, transcriptText: 'hi' } }) } },
  { id: 'i', type: 'sbComponent', props: { kind: 'image', title: 'Img', data: JSON.stringify({ image: { link: 'https://example.com/a.png', alt: 'a' } }) } },
  { id: 'm', type: 'sbAssessment', props: { kind: 'matching', title: 'Match', data: JSON.stringify({ question: 'Q?', pairs: [{ prompt: 'A', options: [{ text: 'Airway', correct: true }, { text: 'B', correct: false }] }] }) } },
];

function kinds(result) {
  return result.blocks.filter(function (b) { return b.type.indexOf('sb') === 0; })
    .map(function (b) { return b.type + ':' + b.props.kind; });
}

var EXPECTED = ['sbComponent:text', 'sbComponent:laerdalForm', 'sbComponent:video', 'sbComponent:image', 'sbAssessment:matching'];

describe('storyboard export -> import round trip (ADAPT-3976)', function () {
  this.timeout(30000);

  it('keeps every card type through Word', function () {
    return convert.blocksToDocx(blocks, 'T', {}, { courseId: 'c1', storyboardId: 's1' })
      .then(function (buf) { return convert.wordToBlocks(buf, { sourceFileName: 'x.docx' }); })
      .then(function (r) { kinds(r).should.eql(EXPECTED); });
  });

  it('keeps every card type through PDF, with fresh block ids', function () {
    return convert.blocksToPdf(blocks, 'T', {})
      .then(function (buf) { return convert.pdfToBlocks(buf, { sourceFileName: 'x.pdf' }); })
      .then(function (r) {
        kinds(r).should.eql(EXPECTED);
        var ids = r.blocks.map(function (b) { return b.id; });
        ids.should.not.containEql('a');
        ids.should.not.containEql('m');
        JSON.parse(r.blocks.filter(function (b) { return b.props.kind === 'laerdalForm'; })[0].props.data)
          .fields[0].control.should.equal('Checkbox');
      });
  });

  it('falls back to prose parsing for a PDF without embedded blocks', function () {
    // A PDF not produced by Storyboard export must still import (lossy path).
    var PDFDocument = require('pdfkit');
    var doc = new PDFDocument();
    var chunks = [];
    doc.on('data', function (c) { chunks.push(c); });
    var done = new Promise(function (resolve) { doc.on('end', resolve); });
    doc.text('Just some text');
    doc.end();
    return done
      .then(function () { return convert.pdfToBlocks(Buffer.concat(chunks), { sourceFileName: 'plain.pdf' }); })
      .then(function (r) { r.blocks.length.should.be.above(0); });
  });
});
