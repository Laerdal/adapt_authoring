# Studio performance guard — read before changing the guarded code

Some code in this repository is the result of a **measured performance programme for the new Studio**
(Dec 2026, measured on the dev instance against a remote DocumentDB). It was designed around one hard rule:

> **Course content shown to an author must never be stale, and existing features (editor, setup, storyboard)
> must not break while we make things faster.**

It is easy to "simplify" this code and silently bring back a slow editor or — worse — stale content.
So these blocks are **architect-owned**: if your change modifies or removes one of them, please talk to
the architect first (`@VadirajJoshi-Laerdal`, also the CODEOWNER of these files) so that the improvement is
not undone and the same work is not repeated.

This is a **warning, not a block**. If your edit is unrelated to the logic below, carry on.

## What is guarded and why

| Block id (`PERF-GUARD:BEGIN <id>`) | What it protects | Why |
|---|---|---|
| `studio-fingerprint`, `studio-fingerprint-assembler` | The Studio shell fingerprint uses only config + course doc + **plugin versions** | Assembling the whole course on every open/save congested the event loop (ADAPT-3854 regressed once by accident). Plugin versions in the key stop a plugin update serving a stale shell. |
| `studio-ensure` | New/duplicated courses restore a cached shell instead of running grunt; no per-ensure course assembly | A fresh course paid a ~13 s grunt build although an identical shell was cached. |
| `studio-nodes`, `canvas-node-transform` | `GET /studio/:t/:c/nodes` returns fresh, canvas-shaped nodes read straight from the DB; one shared transform with `sanitizeCourseJSON` | Lets the editor update the canvas in place. It must **never** read the live-JSON cache, and must never drift from the full course JSON (parity test). |
| `canvas-patch`, `editor-canvas-patch-plan`, `editor-canvas-patch-apply` | In-place canvas updates (model-first canvas), with allowlists, atomic apply and a reload fallback | Removes the iframe reload on text edits. Widening the allowlist without a probe can corrupt question state; any failure must reload, never leave the canvas stale. |
| `editor-title-ref`, `editor-structure-load-deps` | Typing in the course title does not reload the structure/canvas | 6 keystrokes cost 72 requests, a structure reload, ensure and an iframe reload. |
| `editor-save-asset-churn`, `menu-save-asset-churn` | Save does not delete and re-create unchanged asset mappings | 3 requests per asset field on every save. |
| `menu-save-makeitso` | `makeitso` only when the menu really changed | It always forces a full grunt rebuild. |
| `completion-delta-save` | Completion & Progress writes only changed groups | One toggle used to cause 13 writes (7.4 s). |
| `client-get-coalescing`, `client-write-invalidation` | Concurrent identical GETs share one request; **no caching**; cleared around every write | Removes duplicate course/config reads without ever returning data older than the request that started it. |
| `lazy-routes` | Pages are lazy chunks | The dashboard no longer downloads the editor, setup wizard and storyboard (~2 MB). |

## How you are warned

1. **Pre-commit (Husky, runs on `npm install`)** — `scripts/perf-guard.js --staged` prints a warning if a commit
   changes or removes a guarded block. Only the marked blocks are compared, not the whole file.
2. **Before pushing / in review** — `node scripts/perf-guard.js --base origin/develop`; the pipeline prints the same
   warning on pull requests; the files are in `.github/CODEOWNERS`, so the architect is requested as reviewer.
3. **Tests** — `test/studio.fingerprintPerf.js`, `test/studio.canvasNodes.js`, `test/perf.guard.js` and the
   `new-ui-source` vitest suites fail if the guarded behaviour is removed. Their failure messages point back here.

## If you really need to change a guarded block

1. Talk to the architect. Bring the reason and what you measured.
2. Keep the freshness rule above (no stale course content, ever).
3. Update the guard test(s) **and** the block's `PERF-GUARD` comment if the behaviour changes on purpose.
4. Re-measure (`studio-perf` scripts live with the architect) and note the result in the PR.

## For maintainers: adding or moving a guard

Wrap the logic in `// PERF-GUARD:BEGIN <id>` … `// PERF-GUARD:END <id>` and add `{ id, file, summary }` to
`.github/perf-guard.json`. `test/perf.guard.js` checks that every listed block exists exactly once and that every
guarded file is covered by CODEOWNERS.
