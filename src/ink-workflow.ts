import type { Path } from "flatten-svg";
import { prepareArtwork, selectPreparedArtwork, manualPlacementError } from "./artwork.js";
import type { PlanOptions } from "./planning.js";

export type InkMode = "dry-run" | "live";
export type InkStage = "ready" | "running" | "review" | "complete" | "interrupted";
export interface InkJob {
  inks: string[];
  index: number;
  mode: InkMode;
  stage: InkStage;
  originalSelection: Set<string>;
  originalPathSelection?: Set<number>;
  pathSelections?: Map<string, Set<number>>;
  colors?: Map<string, string>;
  interruptionReason?: string;
}
export type InkEvent = "start" | "simulate" | "finished" | "confirm" | "interrupt";

/** Only drawable, selected source strokes; never reinterpret mixed groups as one ink. */
export function availableInks(paths: Path[], options: PlanOptions): string[] {
  if (options.layerMode === "path") {
    const drawable = new Set(prepareArtwork(paths, options).paths.filter((p) => p.points.length > 1).map((p) => p.sourceIndex));
    const pens = options.penAssignments ?? [];
    return pens.filter((pen) => pen.indices.some((index) => drawable.has(index))).map((pen) => pen.name);
  }
  if (options.layerMode !== "stroke") return [];
  return [...new Set(selectPreparedArtwork(prepareArtwork(paths, options), options)
    .filter((p) => p.points.length > 1)
    .map((p) => p.stroke))].sort();
}

export function moveInk(inks: string[], index: number, delta: -1 | 1): string[] {
  const target = index + delta;
  if (index < 0 || index >= inks.length || target < 0 || target >= inks.length) return inks;
  const next = [...inks];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

export function createInkJob(paths: Path[], options: PlanOptions, inks: string[], mode: InkMode): InkJob {
  const available = availableInks(paths, options);
  if (inks.length < 2 || inks.length !== available.length || new Set(inks).size !== inks.length ||
      inks.some((ink) => !available.includes(ink))) throw new Error("Select at least two drawable strokes.");
  // All placement modes are supported, with the full artwork as the coordinate reference.
  if (mode === "live" && manualPlacementError(paths, options)) {
    throw new Error("Invalid manual placement.");
  }
  const job: InkJob = { inks: [...inks], index: 0, mode, stage: "ready", originalSelection: new Set(options.selectedStrokeLayers) };
  if (options.layerMode === "path") {
    const pens = options.penAssignments ?? [];
    const seen = new Set<number>();
    for (const pen of pens) {
      for (const index of pen.indices) {
        if (!Number.isInteger(index) || index < 0 || index >= paths.length || seen.has(index)) throw new Error("Invalid or overlapping pen assignments.");
        seen.add(index);
      }
    }
    job.originalPathSelection = new Set(options.selectedPathIndices);
    job.pathSelections = new Map(pens.map((pen) => [pen.name, new Set(pen.indices)]));
    job.colors = new Map(pens.map((pen) => {
      const colors = new Set(pen.indices.map((index) => paths[index].stroke));
      return [pen.name, colors.size === 1 ? paths[pen.indices[0]].stroke : ""];
    }));
  }
  return job;
}

/** Completion prepares the next live ink; only a separate operator action starts it. */
export function advanceInkJob(job: InkJob, event: InkEvent, reason?: string): InkJob {
  if (event === "interrupt" && job.stage !== "complete" && job.stage !== "interrupted") return { ...job, stage: "interrupted", interruptionReason: reason ?? "Plot interrupted." };
  if (event === "start" && job.mode === "live" && job.stage === "ready") return { ...job, stage: "running" };
  if (event === "simulate" && job.mode === "dry-run" && job.stage === "ready") return { ...job, stage: "review" };
  if (event === "finished" && job.stage === "running") {
    return job.index + 1 === job.inks.length
      ? { ...job, stage: "complete" }
      : { ...job, index: job.index + 1, stage: "ready" };
  }
  if (event === "confirm" && job.stage === "review") {
    return job.index + 1 === job.inks.length
      ? { ...job, stage: "complete" }
      : { ...job, index: job.index + 1, stage: "ready" };
  }
  return job;
}

export function inkSelection(job: InkJob): Set<string> {
  return new Set([job.inks[job.index]]);
}

/** The sequence switches only selection, never the geometry or original transform. */
export function inkPlanSelection(job: InkJob): Partial<PlanOptions> {
  return job.pathSelections
    ? { layerMode: "path", selectedPathIndices: new Set(job.pathSelections.get(job.inks[job.index])) }
    : { selectedStrokeLayers: inkSelection(job) };
}

export function restoreInkSelection(job: InkJob): Partial<PlanOptions> {
  return job.pathSelections
    ? { selectedPathIndices: job.originalPathSelection }
    : { selectedStrokeLayers: job.originalSelection };
}
