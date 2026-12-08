import type { Vec2 } from "./vec.js";

/**
 * Linear-time implementation of optimize-paths@1.2.2 merge semantics.
 * Original algorithm: Jeremy Rose, nornagon/optimize-paths (AGPL-3.0-only).
 * https://github.com/nornagon/optimize-paths/blob/main/src/index.ts
 *
 * Avoid shifting the remaining list and repeatedly copying the growing joined
 * path. Preserve the upstream all-within-tolerance behavior (slice(-1)).
 * Input arrays and point objects are not mutated.
 */
export function joinNearbyPaths(paths: Vec2[][], tolerance: number): Vec2[][] {
  if (!paths.length) return [];
  const tol2 = tolerance * tolerance;
  const result = [paths[0]];
  let ownsLast = false;
  for (let i = 1; i < paths.length; i++) {
    const next = paths[i];
    let last = result[result.length - 1];
    const end = last[last.length - 1];
    const start = next[0];
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    if (dx * dx + dy * dy <= tol2) {
      let first = 0;
      for (; first < next.length; first++) {
        const x = end.x - next[first].x;
        const y = end.y - next[first].y;
        if (!(x * x + y * y <= tol2)) break;
      }
      if (first === next.length) first = next.length - 1;
      if (!ownsLast) {
        last = last.slice();
        result[result.length - 1] = last;
        ownsLast = true;
      }
      for (let j = first; j < next.length; j++) last.push(next[j]);
    } else {
      result.push(next);
      ownsLast = false;
    }
  }
  return result;
}
