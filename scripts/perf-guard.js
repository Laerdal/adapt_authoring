#!/usr/bin/env node
/**
 * PERFORMANCE GUARD checker - WARNING ONLY, never blocks (always exits 0).
 *
 * The Studio performance programme (see .github/PERFORMANCE-GUARD.md) is implemented in a set of marked blocks:
 *     PERF-GUARD:BEGIN <id>  ...code...  PERF-GUARD:END <id>
 * listed in .github/perf-guard.json. This script compares ONLY those blocks between two versions of a file and
 * prints a prominent warning when one was changed or removed, so nobody silently overwrites the logic.
 * Edits elsewhere in the same file are ignored.
 *
 *   node scripts/perf-guard.js --staged            compare the git index with HEAD   (pre-commit hook)
 *   node scripts/perf-guard.js --base origin/develop   compare HEAD with a base ref  (CI / before pushing)
 */
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const MANIFEST = path.join(ROOT, '.github', 'perf-guard.json');
const BEGIN = /PERF-GUARD:BEGIN\s+([\w.-]+)/;
const END = /PERF-GUARD:END\s+([\w.-]+)/;

// Line endings and trailing whitespace are not logic.
function normalise(text) {
  return String(text).replace(/\r\n/g, '\n').split('\n').map(line => line.replace(/\s+$/, '')).join('\n');
}

function extractRegions(text) {
  const regions = {};
  let current = null;
  normalise(text).split('\n').forEach(line => {
    const begin = BEGIN.exec(line);
    if (begin) { current = { id: begin[1], lines: [line] }; return; }
    if (!current) return;
    current.lines.push(line);
    const end = END.exec(line);
    if (end && end[1] === current.id) { regions[current.id] = current.lines.join('\n'); current = null; }
  });
  return regions;
}

// -> [{ id, kind: 'changed' | 'removed' }]. A region that only exists in `newText` (a new guard) is fine.
function compare(oldText, newText) {
  const before = extractRegions(oldText);
  const after = extractRegions(newText);
  return Object.keys(before).reduce((changes, id) => {
    if (!(id in after)) changes.push({ id, kind: 'removed' });
    else if (before[id] !== after[id]) changes.push({ id, kind: 'changed' });
    return changes;
  }, []);
}

function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
}

function tryGit(args) {
  try { return git(args); } catch (e) { return null; }
}

function formatWarning(findings, architect) {
  const lines = [
    '',
    '===================================================================',
    'PERFORMANCE GUARD - architect-owned logic is being changed',
    ''
  ];
  findings.forEach(f => lines.push(`  - ${f.id} [${f.kind}]  ${f.file}`, `      ${f.summary}`));
  lines.push(
    '',
    'This code is the result of a measured Studio performance programme. Changing',
    'or overriding it can silently bring back slow opens/saves, or show STALE course',
    'content to authors. Details: .github/PERFORMANCE-GUARD.md',
    '',
    `Before you commit/merge, talk to the architect (${architect}).`,
    'This is a warning, not a block: if your edit is unrelated to the logic listed',
    'above, carry on.',
    '===================================================================',
    ''
  );
  return lines.join('\n');
}

function run(argv) {
  const manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
  const byFile = {};
  manifest.regions.forEach(r => { (byFile[r.file] = byFile[r.file] || {})[r.id] = r; });

  const staged = argv.includes('--staged');
  const baseAt = argv.indexOf('--base');
  const base = baseAt >= 0 ? argv[baseAt + 1] : null;
  if (!staged && !base) return [];

  const changedFiles = (staged
    ? tryGit(['diff', '--cached', '--name-only', '--diff-filter=ACMDR'])
    : tryGit(['diff', '--name-only', `${base}...HEAD`])) || '';
  const findings = [];
  changedFiles.split('\n').map(f => f.trim()).filter(f => byFile[f]).forEach(file => {
    const oldText = staged ? tryGit(['show', `HEAD:${file}`]) : tryGit(['show', `${base}:${file}`]);
    if (oldText === null) return; // new file: nothing to overwrite
    const newText = (staged ? tryGit(['show', `:${file}`]) : tryGit(['show', `HEAD:${file}`])) || '';
    compare(oldText, newText).forEach(change => {
      const known = byFile[file][change.id];
      findings.push({ ...change, file, summary: known ? known.summary : '(not listed in .github/perf-guard.json)' });
    });
  });
  return findings.length ? [formatWarning(findings, manifest.architect)] : [];
}

if (require.main === module) {
  try {
    run(process.argv.slice(2)).forEach(message => console.log(message));
  } catch (error) {
    // A guard must never get in the way of a commit.
    console.log(`(perf-guard skipped: ${error.message})`);
  }
  process.exit(0);
}

module.exports = { extractRegions, compare, normalise, formatWarning, MANIFEST };
