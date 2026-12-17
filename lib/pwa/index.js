// Preloaded module (see lib/application.js): registers the /api/pwa/* routes through lib/rest, which
// queues them until the server has started - the same mechanism the core routes use.
const rest = require('../rest');
const permissions = require('../permissions');
const routes = require('./routes');

exports = module.exports = {
  init: function () {
    // Bypass the generic policy matcher only; each handler authenticates and checks course access itself.
    permissions.ignoreRoute(/^\/api\/pwa\/?.*$/);
    routes.register(rest);
  }
};
