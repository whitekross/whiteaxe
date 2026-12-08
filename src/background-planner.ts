/**
 * Worker for serializing a plan.
 * Meant to be invoked through the Worker interface.
 */
import type { Path } from "flatten-svg";
import { replan } from "./massager.js";
import { XYMotion } from "./planning.js";

let sourcePaths: Path[] | null = null;
self.addEventListener("message", (m) => {
  const { paths, planOptions } = m.data;
  if (paths) sourcePaths = paths;
  if (!sourcePaths) throw new Error("No artwork loaded in planner.");
  const plan = replan(sourcePaths, planOptions);
  console.time("serializing");
  const motions = plan.toTransferable();
  const buffers = plan.motions
    .filter((m): m is XYMotion => m instanceof XYMotion)
    .flatMap((m) => [m.cols.buffer, m.ts.buffer, m.ss.buffer]);
  console.timeEnd("serializing");
  self.postMessage(motions, { transfer: buffers });
});
