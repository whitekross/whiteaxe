import type { PlacedPath } from "./artwork.js";
import { matchesPathScope, type PathScope } from "./pen-assignments.js";
import type { Vec2 } from "./vec.js";

/** Pick the topmost eligible rendered path. Work in physical paper coordinates. */
export function hitArtworkPath(paths: PlacedPath[], point: Vec2, tolerance: number, scope: PathScope): number | null {
  const r2 = tolerance * tolerance;
  for (let i = paths.length - 1; i >= 0; i--) {
    const path = paths[i];
    if (!matchesPathScope(path, scope)) continue;
    for (let j = 1; j < path.points.length; j++) {
      const a = path.points[j - 1];
      const b = path.points[j];
      if (point.x < Math.min(a.x,b.x)-tolerance || point.x > Math.max(a.x,b.x)+tolerance ||
          point.y < Math.min(a.y,b.y)-tolerance || point.y > Math.max(a.y,b.y)+tolerance) continue;
      const dx = b.x-a.x;
      const dy = b.y-a.y;
      const len = dx*dx+dy*dy;
      const t = len ? Math.max(0, Math.min(1, ((point.x-a.x)*dx+(point.y-a.y)*dy)/len)) : 0;
      const x = point.x-a.x-t*dx;
      const y = point.y-a.y-t*dy;
      if (x*x+y*y <= r2) return path.sourceIndex;
    }
  }
  return null;
}
