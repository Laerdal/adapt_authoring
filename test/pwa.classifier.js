const assert = require('assert');
const { createLoader, plain } = require('./pwa.loader');

describe('pwa classifier', function () {
  const { classifyUrl, classifyScript } = createLoader()('classifier');

  it('classifies embed providers', function () {
    [
      ['https://www.youtube.com/embed/abc', 'youtube'],
      ['https://www.youtube-nocookie.com/embed/abc', 'youtube'],
      ['https://youtu.be/abc', 'youtube'],
      ['https://player.vimeo.com/video/1', 'vimeo'],
      ['https://players.brightcove.net/1/default_default/index.html', 'brightcove'],
      ['https://cdnapisec.kaltura.com/p/1/sp/100/embedIframeJs', 'kaltura']
    ].forEach(([url, service]) => {
      const c = classifyUrl(url);
      assert(c, url);
      assert.strictEqual(c.category, 'embed');
      assert.strictEqual(c.service, service);
    });
  });

  it('classifies analytics, xAPI, UES, AI tutor and SCORM services', function () {
    assert.strictEqual(classifyUrl('https://www.google-analytics.com/collect').service, 'google-analytics');
    assert.strictEqual(classifyUrl('https://www.googletagmanager.com/gtm.js?id=1').service, 'google-analytics');
    assert.strictEqual(classifyUrl('https://static.hotjar.com/c/hotjar-1.js').service, 'hotjar');
    assert.strictEqual(classifyUrl('https://www.googleoptimize.com/optimize.js').service, 'google-optimize');
    assert.strictEqual(classifyUrl('https://lrs.example.com/data/xAPI/statements').service, 'xapi-lrs');
    assert.strictEqual(classifyUrl('https://ues.laerdal.com/api/token').service, 'ues-token-endpoint');
    assert.strictEqual(classifyUrl('https://ues.laerdal.com/api/events').service, 'ues-event-store');
    assert.strictEqual(classifyUrl('https://api.example.com/ai/tutor/ask').service, 'ai-tutor');
    assert.strictEqual(classifyUrl('https://cloud.scorm.com/sc/x').service, 'scorm-cloud');
  });

  it('does not treat ordinary static assets as services', function () {
    assert.strictEqual(classifyUrl('https://cdn.example.com/img/logo.png'), null);
    assert.strictEqual(classifyUrl('https://cdn.example.com/xapi/diagram.png'), null);
    assert.strictEqual(classifyUrl('https://fonts.gstatic.com/s/roboto/v30/a.woff2'), null);
    assert.strictEqual(classifyUrl('https://example.com/about'), null);
    assert.strictEqual(classifyUrl('not a url'), null);
  });

  it('detects SCORM API usage in script text (detect-only)', function () {
    const found = classifyScript('var api = window.API_1484_11; api.Initialize("");');
    assert.strictEqual(found.length, 1);
    assert.strictEqual(found[0].service, 'scorm');
    assert.deepStrictEqual(plain(classifyScript('var a = 1;')), []);
  });
});
