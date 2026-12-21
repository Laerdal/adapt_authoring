/* Offline progress/bookmark persistence (localStorage). Best effort: tracking extensions are
 * disabled in the offline package, so this keeps the learner's place and completion on this device.
 *
 * Finding Adapt: framework 6+ exports the Adapt singleton as an ES module (core/js/adapt, default export)
 * and no longer guarantees a window.Adapt global, so we try window.Adapt first and then the module loader
 * the built course exposes (window.require('core/js/adapt'), which may return the module namespace or the
 * singleton itself). The model collection is core/js/data (Adapt.data is a deprecated alias for it). */
(function () {
  var KEY = '__STORAGE_KEY__';

  function read() {
    try { return JSON.parse(window.localStorage.getItem(KEY)) || {}; } catch (e) { return {}; }
  }
  function write(state) {
    try { window.localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) { /* storage full/blocked */ }
  }

  var state = read();

  // Restore the bookmark before Adapt routes (only when the learner opened the bare URL).
  if (state.location && !window.location.hash) {
    window.location.hash = state.location;
  }
  window.addEventListener('hashchange', function () {
    state = read();
    state.location = window.location.hash;
    write(state);
  });

  function isEmitter(o) { return !!o && typeof o.on === 'function'; }

  function loadModule(name) {
    try {
      if (typeof window.require !== 'function') return null;
      var m = window.require(name);
      if (m && m.default && (isEmitter(m.default) || typeof m.default.each === 'function')) return m.default;
      return m || null;
    } catch (e) { return null; }
  }

  /** @returns {{Adapt: object, data: object}|null} null until both are available */
  function resolveRuntime() {
    var Adapt = null;
    try { if (isEmitter(window.Adapt)) Adapt = window.Adapt; } catch (e) { /* ignore */ }
    if (!Adapt) { var mod = loadModule('core/js/adapt'); if (isEmitter(mod)) Adapt = mod; }
    if (!Adapt) return null;
    var data = loadModule('core/js/data');
    if (!data || typeof data.each !== 'function' || !isEmitter(data)) {
      try { data = Adapt.data || Adapt.components; } catch (e) { data = null; }
    }
    if (!data || typeof data.each !== 'function' || !isEmitter(data)) return null;
    return { Adapt: Adapt, data: data };
  }

  function isStarted(Adapt) {
    try { return typeof Adapt.get === 'function' && !!Adapt.get('_isStarted'); } catch (e) { return false; }
  }

  function attach(runtime) {
    var Adapt = runtime.Adapt;
    var data = runtime.data;
    var restored = false; // do not persist anything before the saved state has been applied

    function restore() {
      if (restored) return;
      restored = true;
      try {
        var done = read().complete || {};
        data.each(function (model) {
          if (done[model.get('_id')]) model.set('_isComplete', true);
        });
      } catch (e) { /* ignore */ }
    }

    try {
      data.on('change:_isComplete', function (model) {
        if (!restored) return;
        var s = read();
        s.complete = s.complete || {};
        if (model.get('_isComplete')) s.complete[model.get('_id')] = true;
        else delete s.complete[model.get('_id')];
        write(s);
      });
      // Already initialised (we were attached late): restore now. Otherwise restore once Adapt initialises.
      if (isStarted(Adapt)) restore();
      else Adapt.once('adapt:initialize', restore);
    } catch (e) { /* ignore */ }
  }

  var tries = 0;
  var timer = setInterval(function () {
    tries++;
    var runtime = null;
    try { runtime = resolveRuntime(); } catch (e) { runtime = null; }
    if (runtime) {
      clearInterval(timer);
      attach(runtime);
    } else if (tries > 240) {
      clearInterval(timer);
    }
  }, 250);
})();
