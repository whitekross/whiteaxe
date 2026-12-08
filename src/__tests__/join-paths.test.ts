import { merge } from "optimize-paths";
import { describe, expect, it } from "vitest";
import { joinNearbyPaths } from "../join-paths.js";
import type { Vec2 } from "../vec.js";

describe("linear path joining", () => {
  it("preserves upstream output for boundaries, reversed paths, all-near points and isolated paths", () => {
    const line = (...xs: number[]) => xs.map(x => ({ x, y: 0 }));
    const paths = [line(0, 1), line(1.1, 1.2), line(1.3, 5), line(5.5, 6), line(8, 7), line(7, 7)];
    const original = JSON.stringify(paths);
    for (const tolerance of [0, 0.1, 0.5, 1, 100]) {
      expect(joinNearbyPaths(paths, tolerance)).toEqual(merge(paths, tolerance));
      expect(JSON.stringify(paths)).toBe(original);
    }
    expect(joinNearbyPaths([], 0.5)).toEqual([]);
  });
  it("matches the original on seeded mixed path distributions", () => {
    let seed = 123456;
    const random = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let sample = 0; sample < 30; sample++) {
      const paths: Vec2[][] = [];
      let x = 0;
      let y = 0;
      for (let i = 0; i < 250; i++) {
        x += (random() - 0.5) * 2;
        y += (random() - 0.5) * 2;
        const line = [{ x, y }];
        const count = 1 + Math.floor(random() * 8);
        for (let j = 0; j < count; j++) {
          x += (random() - 0.5) * 0.8;
          y += (random() - 0.5) * 0.8;
          line.push({ x, y });
        }
        paths.push(line);
      }
      for (const tolerance of [0.05, 0.5, 2]) expect(joinNearbyPaths(paths, tolerance)).toEqual(merge(paths, tolerance));
    }
  });
  it("joins 25,000 adjacent paths without mutating their input arrays", () => {
    const paths = Array.from({ length: 25000 }, (_, i) => [{ x: i, y: 0 }, { x: i + 1, y: 0 }]);
    const joined = joinNearbyPaths(paths, 0.5);
    expect(joined.length).toBe(1);
    expect(joined[0].length).toBe(25001);
    expect(joined[0][25000]).toEqual({ x: 25000, y: 0 });
    expect(paths.every(path => path.length === 2)).toBe(true);
  });
});
