import { describe, expect, it } from "vitest";
import { assignPaths, renamePen, togglePaths } from "../pen-assignments.js";

describe("pen assignments", () => {
  it("moves overlapping selection rather than duplicating paths", () => {
    const first = assignPaths([], "Black fine", new Set([0, 1]));
    const next = assignPaths(first, "Black broad", new Set([1, 2]));
    expect(next).toEqual([{ name: "Black fine", indices: [0] }, { name: "Black broad", indices: [1, 2] }]);
    expect(first[0].indices).toEqual([0, 1]);
    expect(assignPaths(next, "Black broad", new Set([0]))).toEqual([{ name: "Black broad", indices: [0, 1, 2] }]);
  });
  it("renames uniquely and toggles groups without mutating selection", () => {
    const pens = [{ name: "A", indices: [0] }, { name: "B", indices: [1] }];
    expect(renamePen(pens, "A", "B")).toBe(pens);
    expect(renamePen(pens, "A", "C")[0].name).toBe("C");
    const selection = new Set([1]);
    expect(togglePaths(selection, [0, 2], true)).toEqual(new Set([1, 0, 2]));
    expect(selection).toEqual(new Set([1]));
  });
});
