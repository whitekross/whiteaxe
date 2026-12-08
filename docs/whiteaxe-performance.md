# Phase 6 — Large SVG performance

Operator reports slowdown above roughly 50 MB on Ubuntu. Baseline: main commit 400abe9ca473747959789213e3335f5de9aeeddf. This first increment adds measurement only, no runtime changes. The operator identifies path count as a likely independent bottleneck. Treat flattened source path count, point count and input bytes as separate axes. Optimizer behavior also depends on geometry, spacing and pen-lift structure.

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

CI compares 1,000 paths × 100 points and 10,000 paths × 10 points (100,000 generated points each). File sizes and spatial geometry differ, so this is a controlled point-count comparison, not proof that path count alone causes any difference. 50–100 MB and larger path-count cases are opt-in. Browser metrics are wall time and sampled renderer JS heap, not whole-process peak RSS or worker heap. Long tasks are main-thread samples. The script uses a static local server, mocked serial access, no plotting, no device connection. A failed or timed-out result is data, not a reason to silently reduce geometry.

## Path-count stress matrix

Use explicit path counts independently of the size target. `WHITEAXE_BENCH_PATHS` overrides `WHITEAXE_BENCH_MB`. Labels preserve separate JSON reports. The synthetic input counts are known; preview source counts are measured after import and placement (not a measure of optimized pen-down motions).

```sh
export UI_TEST_MODULES=/tmp/whiteaxe-bench
WHITEAXE_BENCH_PATHS=1000 WHITEAXE_BENCH_POINTS=100 WHITEAXE_BENCH_LABEL=1000x100 node tools/benchmark-large-svg.mjs
WHITEAXE_BENCH_PATHS=10000 WHITEAXE_BENCH_POINTS=10 WHITEAXE_BENCH_LABEL=10000x10 node tools/benchmark-large-svg.mjs
WHITEAXE_BENCH_PATHS=50000 WHITEAXE_BENCH_POINTS=2 WHITEAXE_BENCH_LABEL=50000x2 node tools/benchmark-large-svg.mjs
```

Then keep path count fixed and vary points per path (e.g. 1,000 × 10/100/1,000). For real files, record SVG bytes, flattened source path counts and point counts where available; curves may expand during flattening and clipping may create fragments. Measure sorting, joining, planning, preview and heap separately. No assumptions about algorithm complexity without profiling.

## Acceptance

No change to physical coordinates, source identity, order/ownership of pen assignments, clipping or optimizer semantics unless separately validated. Prioritize eliminating hidden preview work and repeated transforms, then evaluate worker lifecycle and rendering architecture with measurements. Preserve Ubuntu-first local operation and WebSerial/CLI compatibility. No automatic hardware commands.

## First optimization increment

Operator identifies initial rendering/estimate and recalculation after layer changes. Cache one exact placement per imported document, independently of selection and pen settings; reuse SVG path strings and bounds, defer the hidden technical preview and ink enumeration, and build layer swatches in one pass. Reuse an idle planning worker for the same artwork, sending only options after the initial clone. Terminate obsolete in-flight workers; stale plans remain blocked. The optimizer still receives independently transformed geometry, so cached preview points are never passed to potentially mutating optimizer routines. This does not yet replace SVG rendering or DOM-based import. Measure candidate on the same fixtures; no hardware claim.

The planner now scans full-document bounds once per source transform and maps only the selected source paths, preserving the original fit arithmetic, clipping and optimizer input order. Manual validation uses exact transformed extrema rather than allocating all placed paths. Regression tests compare exact coordinates to the previous full-transform approach across Fit/Original/Manual, clipping and multiple angles.

## Joining densely adjacent paths

Operator's Unitas SVG contains 22,960 path elements, 127,526 line commands and 68,780 move commands in 14.3 MB; the actual flattened path count is not yet measured. The upstream optimize-paths 1.2.2 merge implementation repeatedly shifts its input queue and concatenates the accumulating line. Replace only this merge with a linear pass that preserves its exact tolerance, prefix-dropping and all-near behavior. The original nearest-neighbor sorter and motion planner remain unchanged. Tests compare output to the pinned upstream dependency on seeded fixtures, plus a 25k-path dense chain. The real artwork is not committed to the repository; local measurements on that file remain pending.

## Dense previews and exact-plan reuse

After operator tests with a 112 MB SVG, replace large Artwork and Plot preview DOMs with Canvas2D (5,000 flattened source paths or 250,000 source points; technical preview also at 20,000 motions). Draw original paper-space geometry in cancellable frame-sized chunks, with raster size capped at four million pixels. SVG overlay preserves placement, margins and marquee; dense click uses geometry-based hit testing restricted to the selection scope. Small files keep SVG rendering. Custom path rows load 200 at a time per expanded group. Cache up to three exact plans, limited to an estimated 128 MiB of retained motion data, per imported artwork; oversized entries are not cached. Settings and active selection changes cannot reuse an incompatible plan; first calculation of a new selection still runs the original planner. No changes to serial/geometry or optimization tolerances. Local validation on the large artwork remains necessary.
