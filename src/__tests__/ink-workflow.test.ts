import type { Path } from "flatten-svg";
import { describe, expect, it } from "vitest";
import { placeArtwork } from "../artwork.js";
import { advanceInkJob, availableInks, createInkJob, inkSelection, moveInk, inkPlanSelection, restoreInkSelection } from "../ink-workflow.js";
import { PaperSize } from "../paper-size.js";
import { defaultPlanOptions, type PlanOptions } from "../planning.js";

const paths: Path[] = [
  { stroke: "red", groupId: "mixed", points: [{ x: 10, y: 10 }, { x: 50, y: 20 }] },
  { stroke: "blue", groupId: "mixed", points: [{ x: 60, y: 40 }, { x: 90, y: 60 }] },
  { stroke: "white", groupId: "other", points: [{ x: 20, y: 70 }, { x: 30, y: 80 }] },
];
const options: PlanOptions = {
  ...defaultPlanOptions,
  layerMode: "stroke",
  selectedStrokeLayers: new Set(["red", "blue"]),
  paperSize: new PaperSize({ x: 100, y: 100 }),
  marginMm: 5,
};
describe("guided ink sequence", () => {
  it("uses selected source strokes, never mixed group names", () => {
    expect(availableInks(paths, options)).toEqual(["blue", "red"]);
    expect(availableInks(paths, { ...options, layerMode: "group" })).toEqual([]);
  });
  it("reorders without mutating the original", () => {
    const inks = ["blue", "red"];
    expect(moveInk(inks, 0, 1)).toEqual(["red", "blue"]);
    expect(inks).toEqual(["blue", "red"]);
    expect(moveInk(inks, 0, -1)).toBe(inks);
  });
  it("rejects duplicate and unselected ink sequences", () => {
    expect(() => createInkJob(paths, options, ["red", "red"], "dry-run")).toThrow();
    expect(() => createInkJob(paths, options, ["red", "white"], "dry-run")).toThrow();
  });
  it("supports Fit, Original and valid Manual live placement, without travel configuration", () => {
    expect(() => createInkJob(paths, { ...options, fitPage: true }, ["red", "blue"], "live")).not.toThrow();
    expect(() => createInkJob(paths, { ...options, fitPage: false }, ["red", "blue"], "live")).not.toThrow();
    expect(() => createInkJob(paths, { ...options, manualPlacement: { x: -1, y: 1, scale: 1 } }, ["red", "blue"], "live")).toThrow();
    expect(() => createInkJob(paths, { ...options, manualPlacement: { x: 1, y: 1, scale: 1 } }, ["red", "blue"], "live")).not.toThrow();
  });
  it("dry run never enters a physical running state", () => {
    const job = createInkJob(paths, options, ["red", "blue"], "dry-run");
    expect(advanceInkJob(job, "start")).toBe(job);
    expect(advanceInkJob(job, "confirm")).toBe(job);
    const review = advanceInkJob(job, "simulate");
    expect(review.stage).toBe("review");
    const next = advanceInkJob(review, "confirm");
    expect(next.stage).toBe("ready");
    expect(next.index).toBe(1);
    expect(advanceInkJob(advanceInkJob(next, "simulate"), "confirm").stage).toBe("complete");
  });
  it("requires separate live start and completion; interruption never advances", () => {
    const job = createInkJob(paths, { ...options, manualPlacement: { x: 1, y: 1, scale: 1 } }, ["red", "blue"], "live");
    expect(advanceInkJob(job, "simulate")).toBe(job);
    const running = advanceInkJob(job, "start");
    expect(advanceInkJob(running, "confirm")).toBe(running);
    const next = advanceInkJob(running, "finished");
    expect(next.stage).toBe("ready");
    expect(next.index).toBe(1);
    expect(advanceInkJob(next, "confirm")).toBe(next);
    expect(advanceInkJob(advanceInkJob(next, "start"), "finished").stage).toBe("complete");
    const interrupted = advanceInkJob(running, "interrupt");
    expect(advanceInkJob(interrupted, "finished")).toBe(interrupted);
    expect(advanceInkJob(interrupted, "confirm")).toBe(interrupted);
  });
  it("keeps full-artwork placement and restores original selection", () => {
    const job = createInkJob(paths, options, ["red", "blue"], "dry-run");
    const before = placeArtwork(paths, options);
    const first = placeArtwork(paths, { ...options, selectedStrokeLayers: inkSelection(job) });
    expect(first).toEqual(before.filter((p) => p.stroke === "red"));
    const next = advanceInkJob(advanceInkJob(job, "simulate"), "confirm");
    expect(placeArtwork(paths, { ...options, selectedStrokeLayers: inkSelection(next) })).toEqual(before.filter((p) => p.stroke === "blue"));
    expect(job.originalSelection).toEqual(options.selectedStrokeLayers);
  });
});

describe("custom pen assignments", () => {
  it("uses separate pens for identical colors and preserves source geometry", () => {
    const artwork = [...paths, { ...paths[0], points: [{ x: 90, y: 80 }, { x: 95, y: 95 }] }];
    const custom: PlanOptions = { ...options, layerMode: "path", selectedPathIndices: new Set([0, 3]), penAssignments: [
      { name: "Red fine", indices: [0] }, { name: "Red broad", indices: [3] }, { name: "Mixed pen", indices: [1, 2] },
    ] };
    const job = createInkJob(artwork, custom, ["Red broad", "Red fine", "Mixed pen"], "dry-run");
    const all = placeArtwork(artwork, { ...custom, layerMode: "all" });
    expect(placeArtwork(artwork, { ...custom, ...inkPlanSelection(job) })).toEqual(all.filter((p) => p.sourceIndex === 3));
    const next = advanceInkJob(advanceInkJob(job, "simulate"), "confirm");
    expect(placeArtwork(artwork, { ...custom, ...inkPlanSelection(next) })).toEqual(all.filter((p) => p.sourceIndex === 0));
    expect(restoreInkSelection(job)).toEqual({ selectedPathIndices: new Set([0, 3]) });
    expect(job.colors?.get("Red fine")).toBe("red");
  });
  it("rejects duplicated paths across pens", () => {
    expect(() => createInkJob(paths, { ...options, layerMode: "path", penAssignments: [
      { name: "A", indices: [0, 1] }, { name: "B", indices: [1, 2] },
    ] }, ["A", "B"], "dry-run")).toThrow("overlapping");
  });
});
