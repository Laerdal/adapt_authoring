const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const TEMPLATE = path.join(__dirname, '..', 'lib', 'pwa', 'templates', 'sw.js');

// Runs the generated sw.js in a vm with a minimal fake Service Worker environment.
function loadServiceWorker({ precache, version = 'v1', existingCaches = [], network = {} }) {
  const source = fs.readFileSync(TEMPLATE, 'utf8')
    .replace('__VERSION__', version).replace('__PRECACHE__', JSON.stringify(precache));
  const listeners = {};
  const stores = new Map(existingCaches.map(n => [n, new Map()]));
  const fetched = [];
  const key = (req, ignoreSearch) => {
    const u = new URL(typeof req === 'string' ? req : req.url);
    return ignoreSearch ? u.origin + u.pathname : u.href;
  };
  const makeCache = (map) => ({
    async addAll(reqs) {
      for (const r of reqs) {
        const res = await fakeFetch(r);
        if (!res.ok) throw new TypeError('addAll failed for ' + r.url);
        map.set(key(r, true), res);
      }
    },
    async match(req) {
      const hit = map.get(key(req, true));
      return hit ? hit.clone() : undefined;
    }
  });
  async function fakeFetch(req) {
    const url = typeof req === 'string' ? req : req.url;
    fetched.push(url);
    const body = network[new URL(url).pathname];
    if (body === undefined) return new Response('nf', { status: 404 });
    return new Response(body, { status: 200, headers: { 'Content-Type': 'video/mp4' } });
  }
  const self = {
    registration: { scope: 'https://learn.test/course/' },
    location: { origin: 'https://learn.test' },
    addEventListener(name, fn) { listeners[name] = fn; },
    skipWaiting() { self.skipped = true; return Promise.resolve(); },
    clients: { claim() { self.claimed = true; return Promise.resolve(); } }
  };
  const caches = {
    async open(name) { if (!stores.has(name)) stores.set(name, new Map()); return makeCache(stores.get(name)); },
    async keys() { return Array.from(stores.keys()); },
    async delete(name) { return stores.delete(name); }
  };
  vm.runInNewContext(source, { self, caches, fetch: fakeFetch, Request, Response, URL, Promise, Blob, String, parseInt, Math }, { filename: 'sw.js' });

  async function dispatch(name, event) {
    let pending;
    event.waitUntil = p => { pending = p; };
    event.respondWith = p => { pending = p; };
    listeners[name](event);
    return pending;
  }
  return { self, stores, fetched, listeners, dispatch };
}

describe('pwa service worker (sw.js template)', function () {
  const precache = ['index.html', 'offline-assets/media/h/aa-v.mp4', 'adapt/css/a%20b.css'];
  const network = { '/course/index.html': '<html>cached</html>', '/course/offline-assets/media/h/aa-v.mp4': '0123456789', '/course/adapt/css/a%20b.css': 'x', '/course/live.json': '{}' };

  it('is valid JavaScript with its placeholders replaced', function () {
    const src = fs.readFileSync(TEMPLATE, 'utf8');
    assert.doesNotThrow(() => new vm.Script(src.replace('__PRECACHE__', '[]'), { filename: 'sw.js' }));
  });

  it('install precaches every listed file into a versioned cache and activates immediately', async function () {
    const sw = loadServiceWorker({ precache, version: '20260101', network });
    await sw.dispatch('install', {});
    assert.deepStrictEqual(Array.from(sw.stores.keys()), ['adapt-pwa-20260101']);
    assert.strictEqual(sw.stores.get('adapt-pwa-20260101').size, 3);
    assert.strictEqual(sw.self.skipped, true);
  });

  it('install fails (so the old worker stays) when a precache file cannot be fetched', async function () {
    const sw = loadServiceWorker({ precache: ['index.html', 'missing.png'], network });
    await assert.rejects(sw.dispatch('install', {}));
  });

  it('activate removes old adapt-pwa caches only and claims clients', async function () {
    const sw = loadServiceWorker({ precache, version: 'v2', existingCaches: ['adapt-pwa-v1', 'adapt-pwa-v2', 'other-app'], network });
    await sw.dispatch('activate', {});
    assert.deepStrictEqual(Array.from(sw.stores.keys()).sort(), ['adapt-pwa-v2', 'other-app']);
    assert.strictEqual(sw.self.claimed, true);
  });

  it('serves same-origin requests cache-first (ignoring ?timestamp) and navigations fall back to index.html', async function () {
    const sw = loadServiceWorker({ precache, network });
    await sw.dispatch('install', {});
    sw.fetched.length = 0;
    const css = await sw.dispatch('fetch', { request: new Request('https://learn.test/course/adapt/css/a%20b.css?timestamp=9') });
    assert.strictEqual(await css.text(), 'x');
    // Request.mode cannot be 'navigate' for constructed requests, so emulate it
    const navReq = { url: 'https://learn.test/course/some/deep', method: 'GET', mode: 'navigate', headers: new Headers() };
    const page = await sw.dispatch('fetch', { request: navReq });
    assert.strictEqual(await page.text(), '<html>cached</html>');
    assert.strictEqual(sw.fetched.length, 0, 'served from cache without touching the network');
    const live = await sw.dispatch('fetch', { request: new Request('https://learn.test/course/live.json') });
    assert.strictEqual(await live.text(), '{}');
    assert.deepStrictEqual(sw.fetched, ['https://learn.test/course/live.json'], 'uncached same-origin request falls through to the network');
  });

  it('does not intercept cross-origin or non-GET requests (network only)', async function () {
    const sw = loadServiceWorker({ precache, network });
    let responded = false;
    sw.listeners.fetch({ request: new Request('https://cdn.other.test/x.png'), respondWith() { responded = true; } });
    sw.listeners.fetch({ request: new Request('https://learn.test/course/a', { method: 'POST', body: 'x' }), respondWith() { responded = true; } });
    assert.strictEqual(responded, false);
  });

  it('answers Range requests with 206 from the cached blob (start-end, open-ended, suffix) and 416 when unsatisfiable', async function () {
    const sw = loadServiceWorker({ precache, network });
    await sw.dispatch('install', {});
    const url = 'https://learn.test/course/offline-assets/media/h/aa-v.mp4';
    const ask = async (range) => sw.dispatch('fetch', { request: new Request(url, { headers: { Range: range } }) });

    let res = await ask('bytes=2-5');
    assert.strictEqual(res.status, 206);
    assert.strictEqual(await res.text(), '2345');
    assert.strictEqual(res.headers.get('Content-Range'), 'bytes 2-5/10');
    assert.strictEqual(res.headers.get('Content-Length'), '4');
    assert.strictEqual(res.headers.get('Accept-Ranges'), 'bytes');
    assert.strictEqual(res.headers.get('Content-Type'), 'video/mp4');

    res = await ask('bytes=7-');
    assert.strictEqual(await res.text(), '789');
    res = await ask('bytes=-3');
    assert.strictEqual(await res.text(), '789');
    res = await ask('bytes=0-999');
    assert.strictEqual(res.headers.get('Content-Range'), 'bytes 0-9/10');
    res = await ask('bytes=50-60');
    assert.strictEqual(res.status, 416);
    assert.strictEqual(res.headers.get('Content-Range'), 'bytes */10');
  });
});
