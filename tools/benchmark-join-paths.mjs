import { performance } from "node:perf_hooks";
import { merge } from "optimize-paths";
import { joinNearbyPaths } from "../dist/server/join-paths.js";
import assert from "node:assert/strict";

const paths = Array.from({ length: 23000 }, (_, i) => [
  { x: i, y: 0 }, { x: i + 0.25, y: 0 }, { x: i + 1, y: 0 },
]);
const measure = fn => {
  const start = performance.now();
  const result = fn(paths, 0.5);
  return { ms: performance.now() - start, result };
};
const old = measure(merge);
const next = measure(joinNearbyPaths);
assert.deepEqual(next.result, old.result);
console.log(JSON.stringify({ paths: paths.length, outputPaths: next.result.length, originalMs: old.ms, linearMs: next.ms, identicalOutput: true }));
