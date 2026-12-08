import type { Plan, PlanOptions } from "./planning.js";
import { XYMotion } from "./planning.js";

/** Only motion-affecting settings belong in the key; source identity is tracked by the caller. */
export function planCacheKey(options: PlanOptions): string {
  const { penAssignments: _pens, selectedStrokeLayers, selectedGroupLayers, selectedPathIndices, ...rest } = options;
  return JSON.stringify({
    ...rest,
    selection: options.layerMode === "stroke" ? [...selectedStrokeLayers].sort()
      : options.layerMode === "group" ? [...selectedGroupLayers].sort()
      : options.layerMode === "path" ? [...(selectedPathIndices ?? [])].sort((a,b) => a-b) : [],
  });
}

export function estimatePlanBytes(plan: Plan): number {
  // Conservative approximation, including object and array overhead in addition to buffers.
  let bytes = 0;
  for (const motion of plan.motions) {
    bytes += motion instanceof XYMotion ? 256 + motion.cols.byteLength + motion.ts.byteLength + motion.ss.byteLength : 96;
  }
  return bytes;
}

export class PlanCache {
  private entries = new Map<string, { plan: Plan; bytes: number }>();
  private bytes = 0;
  constructor(private budget = 128 * 1024 * 1024, private limit = 3) {}
  get(key: string): Plan | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.plan;
  }
  set(key: string, plan: Plan) {
    const previous = this.entries.get(key);
    if (previous) { this.bytes -= previous.bytes; this.entries.delete(key); }
    const bytes = estimatePlanBytes(plan);
    if (bytes > this.budget) return;
    this.entries.set(key, { plan, bytes });
    this.bytes += bytes;
    for (const [oldKey, entry] of this.entries) {
      if (this.bytes <= this.budget && this.entries.size <= this.limit) break;
      this.entries.delete(oldKey);
      this.bytes -= entry.bytes;
    }
  }
  clear() { this.entries.clear(); this.bytes = 0; }
}
