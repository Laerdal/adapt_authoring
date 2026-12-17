/* Offline progress/bookmark persistence (localStorage). Best effort: tracking extensions are
 * disabled in the offline package, so this keeps the learner's place and completion on this device. */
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

  function attach(Adapt) {
    try {
      var data = Adapt.data || Adapt.components;
      if (!data) return;
      Adapt.once('adapt:initialize', function () {
        try {
          var done = read().complete || {};
          data.each(function (model) {
            if (done[model.get('_id')]) model.set('_isComplete', true);
          });
        } catch (e) { /* ignore */ }
      });
      data.on('change:_isComplete', function (model) {
        var s = read();
        s.complete = s.complete || {};
        if (model.get('_isComplete')) s.complete[model.get('_id')] = true;
        else delete s.complete[model.get('_id')];
        write(s);
      });
    } catch (e) { /* ignore */ }
  }

  var tries = 0;
  var timer = setInterval(function () {
    tries++;
    if (window.Adapt && typeof window.Adapt.on === 'function') {
      clearInterval(timer);
      attach(window.Adapt);
    } else if (tries > 240) {
      clearInterval(timer);
    }
  }, 250);
})();
