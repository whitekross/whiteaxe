import { describe, expect, it } from "vitest";
import { PlanCache, planCacheKey } from "../plan-cache.js";
import { defaultPlanOptions, Plan, PenMotion } from "../planning.js";

describe("bounded exact-plan cache", () => {
  it("uses only the active selection and includes motion settings", () => {
    const a = { ...defaultPlanOptions, selectedStrokeLayers: new Set(["red","black"]) };
    expect(planCacheKey(a)).toBe(planCacheKey({ ...a, selectedStrokeLayers: new Set(["black","red"]), selectedPathIndices: new Set([1]), penAssignments: [{name:"A", indices:[1]}] }));
    expect(planCacheKey(a)).not.toBe(planCacheKey({ ...a, selectedStrokeLayers: new Set(["red"]) }));
    expect(planCacheKey(a)).not.toBe(planCacheKey({ ...a, penDownMaxVelocity: 99 }));
    expect(planCacheKey(a)).not.toBe(planCacheKey({ ...a, manualPlacement: { x: 1, y: 1, scale: 1 } }));
  });
  it("evicts least recently used plans and rejects oversize entries", () => {
    const cache = new PlanCache(200, 2);
    const a = new Plan([new PenMotion(1,2,0.1)]);
    const b = new Plan([new PenMotion(2,1,0.1)]);
    cache.set("a",a); cache.set("b",b);
    expect(cache.get("a")).toBe(a);
    cache.set("c",b);
    expect(cache.get("b")).toBeUndefined();
    expect(cache.get("a")).toBe(a);
    cache.set("large",new Plan([a.motions[0],a.motions[0],a.motions[0]]));
    expect(cache.get("large")).toBeUndefined();
    cache.clear();
    expect(cache.get("a")).toBeUndefined();
  });
});
