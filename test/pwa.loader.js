// Shared helper for the pwa.* tests (no tests of its own).
// Loads lib/pwa modules in a vm context, resolving sibling requires ('./x') through the same loader
// so that stubs can be injected - same style as test/outputmanager.themeVariables.js.
const fs = require('fs-extra');
const path = require('path');
const vm = require('vm');

const PWA_DIR = path.join(__dirname, '..', 'lib', 'pwa');

function createLoader(overrides = {}) {
  const registry = {};

  function load(name) {
    if (Object.prototype.hasOwnProperty.call(overrides, name)) return overrides[name];
    if (registry[name]) return registry[name].exports;
    const filename = path.join(PWA_DIR, name + '.js');
    const module = { exports: {} };
    registry[name] = module;
    const context = {
      module,
      exports: module.exports,
      __dirname: PWA_DIR,
      __filename: filename,
      process,
      Buffer,
      URL,
      AbortController,
      console,
      setTimeout,
      clearTimeout,
      require(request) {
        if (Object.prototype.hasOwnProperty.call(overrides, request)) return overrides[request];
        if (request.startsWith('./')) return load(request.slice(2));
        if (request.startsWith('../')) return require(path.join(PWA_DIR, request));
        return require(request);
      }
    };
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), context, { filename });
    return module.exports;
  }

  return load;
}

// Values created inside the vm context have foreign prototypes; normalise before deepStrictEqual.
const plain = value => JSON.parse(JSON.stringify(value));

module.exports = { createLoader, plain };
