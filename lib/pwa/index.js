// Preloaded module (see lib/application.js): registers the /api/pwa/* routes through lib/rest, which
// queues them until the server has started - the same mechanism the core routes use.
const rest = require('../rest');
const permissions = require('../permissions');
const routes = require('./routes');
const jobRunner = require('./jobRunner');

exports = module.exports = {
  init: function () {
    // Bypass the generic policy matcher only; each handler authenticates and checks course access itself.
    permissions.ignoreRoute(/^\/api\/pwa\/?.*$/);
    routes.register(rest);
    // Remove expired export ZIPs of every course (delayed + hourly, never blocks startup or keeps the process alive).
    jobRunner.startSweeper({ log: msg => require('../logger').log('info', msg) });
  }
};
