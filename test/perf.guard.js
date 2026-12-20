/**
 * Performance guard (see .github/PERFORMANCE-GUARD.md). Pure logic / fs only: no DB, no config file, safe for CI.
 *
 * 1. The checker (scripts/perf-guard.js) detects a changed/removed guarded block and ignores everything else.
 * 2. The guard cannot rot: every block in .github/perf-guard.json exists exactly once in its file, no marker is
 *    unlisted, every guarded file has a CODEOWNER, and the pre-commit hook still runs the checker.
 */
const fs = require('fs');
const path = require('path');
const should = require('should');
const guard = require('../scripts/perf-guard');

const read = rel => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
const manifest = JSON.parse(read('.github/perf-guard.json'));
const HELP = `PERFORMANCE GUARD: this protects architect-owned Studio performance logic. Talk to the architect (${manifest.architect}) before changing it - see .github/PERFORMANCE-GUARD.md.`;

function ensure(condition, message) {
  if (!condition) throw new Error(`${message}\n${HELP}`);
}

const count = (text, needle) => text.split(needle).length - 1;

describe('Performance guard checker', function () {
  const base = ['before', '// PERF-GUARD:BEGIN a', 'logic();', '// PERF-GUARD:END a', 'after'].join('\n');

  it('ignores edits outside guarded blocks', function () {
    guard.compare(base, base.replace('before', 'edited').replace('after', 'edited too')).should.eql([]);
  });

  it('flags a changed guarded block', function () {
    guard.compare(base, base.replace('logic();', 'otherLogic();')).should.eql([{ id: 'a', kind: 'changed' }]);
  });

  it('flags a removed guarded block (markers deleted)', function () {
    guard.compare(base, 'before\nafter').should.eql([{ id: 'a', kind: 'removed' }]);
  });

  it('does not care about line endings or trailing whitespace', function () {
    guard.compare(base, base.replace(/\n/g, '\r\n').replace('logic();', 'logic();   ')).should.eql([]);
  });

  it('does not flag a brand-new guarded block', function () {
    guard.compare('plain', base).should.eql([]);
  });

  it('the warning names the architect and says it is not a block', function () {
    const text = guard.formatWarning([{ id: 'a', kind: 'changed', file: 'f.js', summary: 's' }], '@architect');
    text.should.containEql('talk to the architect (@architect)');
    text.should.containEql('warning, not a block');
  });
});

describe('Performance guard integrity', function () {
  const files = [...new Set(manifest.regions.map(r => r.file))];

  it('every listed block exists exactly once (BEGIN and END) in its file', function () {
    manifest.regions.forEach(region => {
      const text = read(region.file);
      ensure(count(text, `PERF-GUARD:BEGIN ${region.id} `) === 1, `${region.file}: block "${region.id}" BEGIN marker missing or duplicated`);
      ensure(count(text, `PERF-GUARD:END ${region.id}`) === 1, `${region.file}: block "${region.id}" END marker missing or duplicated`);
      ensure(text.indexOf(`PERF-GUARD:BEGIN ${region.id} `) < text.indexOf(`PERF-GUARD:END ${region.id}`), `${region.file}: block "${region.id}" END comes before BEGIN`);
    });
  });

  it('no marker in a guarded file is missing from .github/perf-guard.json', function () {
    const listed = new Set(manifest.regions.map(r => r.id));
    files.forEach(file => {
      Object.keys(guard.extractRegions(read(file))).forEach(id => ensure(listed.has(id), `${file}: block "${id}" is not listed in .github/perf-guard.json`));
    });
  });

  it('every guarded file has a CODEOWNER (the architect is requested on pull requests)', function () {
    const owners = read('.github/CODEOWNERS');
    files.forEach(file => ensure(owners.includes(`/${file}`) && owners.includes(manifest.architect), `${file} is not covered by .github/CODEOWNERS`));
  });

  it('the pre-commit hook still runs the checker', function () {
    ensure(read('.husky/pre-commit').includes('scripts/perf-guard.js --staged'), '.husky/pre-commit no longer runs scripts/perf-guard.js');
  });
});
