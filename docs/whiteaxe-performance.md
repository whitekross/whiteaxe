# Phase 6 — Large SVG performance

Operator reports slowdown above roughly 50 MB on Ubuntu. Baseline: main commit 400abe9ca473747959789213e3335f5de9aeeddf. This first increment adds measurement only, no runtime changes.

## Hypotheses from inspection (not measured yet)

- SVG import parses, imports and attaches the document to the main thread DOM before flattening. Large paths can consume considerable memory.
- usePlan creates a worker and clones the full source path list on every option change. Worker output is already transferred using typed-array buffers.
- Artwork preview builds React/SVG nodes and long path strings. The technical preview is also built eagerly even when hidden. availableInks computes placed geometry even with the multicolor panel closed. Manual validation/bounds can repeat full geometry transformations.
- Optimization (sort/join), motion planning and JSON plan upload can dominate depending on path count and points per path. The current HTTP body limit is 200 MB, which is not an SVG input limit.

## Reproduce

On Ubuntu with Node 24, Chrome and existing repo dependencies:

```sh
npm run build:ui
npm install --prefix /tmp/whiteaxe-bench --no-save --no-package-lock --ignore-scripts playwright-core@1.56.1
UI_TEST_MODULES=/tmp/whiteaxe-bench WHITEAXE_BENCH_MB=2 node tools/benchmark-large-svg.mjs
UI_TEST_MODULES=/tmp/whiteaxe-bench WHITEAXE_BENCH_MB=50 WHITEAXE_BENCH_POINTS=1000 node tools/benchmark-large-svg.mjs
```

Try 10 MB before 50 or 100 MB on low-memory machines. Vary WHITEAXE_BENCH_POINTS (e.g. 100 vs 1000) to distinguish many short paths from fewer dense paths. Set WHITEAXE_BENCH_FILE=/absolute/path/to/file.svg to use a real artwork locally; the file is not uploaded anywhere. WHITEAXE_UI_DIR can point at a separate baseline build. WHITEAXE_BENCH_TIMEOUT_MS defaults to 180000 for individual browser waits. Run several times with the same settings and report medians, failures and machine specs; compare with same Chrome/Node. JSON output: ui-test-results/large-svg-benchmark.json (overwritten each run).

CI runs a small 2 MB baseline only; 50–100 MB cases are opt-in. Browser metrics are wall time and sampled renderer JS heap, not whole-process peak RSS or worker heap. Long tasks are main-thread samples. The script uses a static local server, mocked serial access, no plotting, no device connection. A failed or timed-out result is data, not a reason to silently reduce geometry.

## Acceptance

No change to physical coordinates, source identity, order/ownership of pen assignments, clipping or optimizer semantics unless separately validated. Prioritize eliminating hidden preview work and repeated transforms, then evaluate worker lifecycle and rendering architecture with measurements. Preserve Ubuntu-first local operation and WebSerial/CLI compatibility. No automatic hardware commands.
