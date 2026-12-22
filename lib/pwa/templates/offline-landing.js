/* Learner landing for the offline (PWA) package: a small overlay on the course that lets the learner save
 * it for offline use and shows the progress. Only exists in the exported package (never in the Studio).
 *
 *   idle    -> "Save for offline" button (registers the service worker, which precaches the whole package)
 *   saving  -> "Saving..." + progress (messages from sw.js: adapt-pwa:progress)
 *   ready   -> "Ready for offline use on this device" (the service worker verified every file); auto-hides
 *   error   -> "Retry download"
 * Once the course is saved the overlay never appears again on this device (localStorage, per scope).
 * Messages: sw.js -> page  adapt-pwa:progress {done,total} | adapt-pwa:ready | adapt-pwa:error {message}
 *                          adapt-pwa:status {ready} (answer to the page's adapt-pwa:status request) */
(function () {
  var APP_NAME = __APP_NAME_JSON__;
  var TEAL = '#07545D';
  var HIDE_DELAY_MS = 3000;
  var TEXT = {
    intro: "Save the course while you're connected. Keep this page open until your course is ready.",
    save: 'Save for offline',
    saving: 'Saving…',
    ready: 'Ready for offline use on this device',
    retry: 'Retry download',
    failed: 'The course could not be saved. Check your connection and try again.',
    notNow: 'Not now',
    open: 'Open course'
  };

  if (!('serviceWorker' in navigator)) return; // unsupported browser or insecure context: course works online only
  window.adaptPwaManualSave = true; // tells the inline registration snippet that this script registers sw.js

  var scopeKey = 'adapt-pwa-saved:' + new URL('./', window.location.href).href;
  var state = 'idle';
  var progress = { done: 0, total: 0 };
  var ui = null;
  var dismissed = false;
  var hideTimer = null;

  function isSaved() {
    try { return !!window.localStorage.getItem(scopeKey); } catch (e) { return false; }
  }
  function markSaved(version) {
    try { window.localStorage.setItem(scopeKey, String(version || '1')); } catch (e) { /* storage blocked */ }
  }
  function clearSaved() {
    try { window.localStorage.removeItem(scopeKey); } catch (e) { /* storage blocked */ }
  }

  function register() {
    return typeof window.adaptPwaRegisterSw === 'function'
      ? window.adaptPwaRegisterSw()
      : navigator.serviceWorker.register('sw.js', { scope: './' });
  }

  /* ---------------------------------------------------------------- view */

  function el(tag, attrs, text) {
    var node = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) { node.setAttribute(k, attrs[k]); });
    if (text !== undefined) node.textContent = text;
    return node;
  }

  var CSS =
    '#adapt-pwa-landing{position:fixed;left:0;top:0;right:0;bottom:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;' +
    'background:rgba(7,84,93,.55);font-family:Arial,Helvetica,sans-serif}' +
    '#adapt-pwa-landing .apl-card{box-sizing:border-box;width:min(92vw,26rem);padding:1.75rem 1.5rem;border-radius:.75rem;background:#fff;color:#1d2b2d;' +
    'text-align:center;box-shadow:0 .5rem 2rem rgba(0,0,0,.3)}' +
    '#adapt-pwa-landing h2{margin:0 0 .75rem;font-size:1.4rem;color:' + TEAL + '}' +
    '#adapt-pwa-landing p{margin:0 0 1rem;line-height:1.45}' +
    '#adapt-pwa-landing .apl-status{font-weight:bold;min-height:1.4rem}' +
    '#adapt-pwa-landing progress{width:100%;height:.75rem;margin:0 0 1rem;accent-color:' + TEAL + '}' +
    '#adapt-pwa-landing button{font:inherit;cursor:pointer;border-radius:.4rem;padding:.65rem 1.25rem;margin:.25rem;border:2px solid ' + TEAL + '}' +
    '#adapt-pwa-landing .apl-primary{background:' + TEAL + ';color:#fff}' +
    '#adapt-pwa-landing .apl-secondary{background:#fff;color:' + TEAL + '}' +
    '#adapt-pwa-landing button:focus{outline:3px solid #ffbf47;outline-offset:2px}' +
    '#adapt-pwa-landing [hidden]{display:none}';

  function build() {
    var style = el('style');
    style.textContent = CSS;
    var root = el('div', { id: 'adapt-pwa-landing' });
    var card = el('div', { 'class': 'apl-card', role: 'dialog', 'aria-modal': 'false', 'aria-labelledby': 'adapt-pwa-landing-title' });
    var title = el('h2', { id: 'adapt-pwa-landing-title' }, APP_NAME);
    var intro = el('p', {}, TEXT.intro);
    var status = el('p', { 'class': 'apl-status', role: 'status', 'aria-live': 'polite' });
    var bar = el('progress', { max: '100', value: '0', 'aria-label': 'Download progress' });
    var action = el('button', { type: 'button', 'class': 'apl-primary' }, TEXT.save);
    var later = el('button', { type: 'button', 'class': 'apl-secondary' }, TEXT.notNow);
    action.addEventListener('click', onAction);
    later.addEventListener('click', function () { dismissed = true; render(); });
    [title, intro, status, bar, action, later].forEach(function (n) { card.appendChild(n); });
    root.appendChild(style);
    root.appendChild(card);
    document.body.appendChild(root);
    return { root: root, intro: intro, status: status, bar: bar, action: action, later: later };
  }

  function render() {
    if (isSaved() && state !== 'ready') return remove(); // saved on an earlier visit: stay out of the way
    if (dismissed) { if (ui) ui.root.setAttribute('hidden', ''); return; }
    if (!ui) {
      if (!document.body) return;
      ui = build();
    }
    ui.root.removeAttribute('hidden');
    var saving = state === 'saving';
    ui.intro.hidden = state === 'ready';
    ui.bar.hidden = !saving;
    ui.status.textContent = state === 'saving' ? TEXT.saving + (progress.total ? ' ' + percent() + '%' : '')
      : state === 'ready' ? TEXT.ready : state === 'error' ? TEXT.failed : '';
    if (saving && progress.total) ui.bar.setAttribute('value', String(percent()));
    ui.action.hidden = saving;
    ui.action.textContent = state === 'ready' ? TEXT.open : state === 'error' ? TEXT.retry : TEXT.save;
    ui.later.hidden = state === 'ready';
    if (state === 'idle' || state === 'error') focus(ui.action);
  }

  function focus(node) { if (typeof node.focus === 'function') node.focus(); }
  function percent() { return Math.min(100, Math.round(progress.done / progress.total * 100)); }
  function remove() {
    if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; }
    if (ui && ui.root.parentNode) ui.root.parentNode.removeChild(ui.root);
    ui = null;
  }

  /* ---------------------------------------------------------------- state */

  function set(next) {
    state = next;
    render();
  }

  function onReady(version) {
    var visible = !!ui && !dismissed; // a silent update of an already saved course must not pop up
    markSaved(version);
    state = 'ready';
    if (!visible) return;
    render();
    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = setTimeout(function () { dismissed = true; remove(); }, HIDE_DELAY_MS);
  }

  function onAction() {
    if (state === 'ready') { dismissed = true; return remove(); }
    start();
  }

  function onMessage(event) {
    var data = event && event.data;
    if (!data || typeof data.type !== 'string') return;
    if (data.type === 'adapt-pwa:progress') {
      progress = { done: data.done || 0, total: data.total || 0 };
      if (state !== 'ready') set('saving');
    } else if (data.type === 'adapt-pwa:ready') {
      onReady(data.version);
    } else if (data.type === 'adapt-pwa:status') {
      if (data.ready) onReady(data.version);
      else if (state === 'saving') set('error');
    } else if (data.type === 'adapt-pwa:error') {
      if (!isSaved()) set('error');
    }
  }

  /** Ask the active worker to verify that every file of the package is in its cache. */
  function askStatus(worker) {
    if (worker && typeof worker.postMessage === 'function') worker.postMessage({ type: 'adapt-pwa:status' });
  }

  function watch(registration) {
    var worker = registration.installing || registration.waiting || registration.active;
    if (!worker) return;
    if (registration.active && !registration.installing) askStatus(registration.active);
    if (worker.addEventListener) {
      worker.addEventListener('statechange', function () {
        if (worker.state === 'activated') askStatus(worker);
        else if (worker.state === 'redundant' && state !== 'ready' && !isSaved()) set('error');
      });
    }
  }

  function start() {
    progress = { done: 0, total: 0 };
    set('saving');
    var attempt;
    try { attempt = register(); } catch (e) { attempt = Promise.reject(e); }
    attempt.then(watch, function () { set('error'); });
  }

  function init() {
    if (typeof navigator.serviceWorker.startMessages === 'function') navigator.serviceWorker.startMessages();
    navigator.serviceWorker.addEventListener('message', onMessage);
    if (isSaved()) {
      // Saved on an earlier visit: keep the worker registered/updated silently. If the registration is gone
      // (site data cleared) the course has to be saved again.
      navigator.serviceWorker.getRegistration('./').then(function (registration) {
        if (!registration) { clearSaved(); set('idle'); return; }
        register().then(function () {}, function () {});
      }, function () {});
      return;
    }
    navigator.serviceWorker.getRegistration('./').then(function (registration) {
      if (registration && (registration.installing || registration.waiting)) { set('saving'); watch(registration); }
      else if (registration && registration.active) { set('saving'); watch(registration); } // verify what an earlier visit saved
      else set('idle');
    }, function () { set('idle'); });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
