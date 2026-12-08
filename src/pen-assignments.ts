import type { PlanOptions } from "./planning.js";

export type PenAssignment = NonNullable<PlanOptions["penAssignments"]>[number];

/** Assign each source path to at most one physical pen. Existing ownership moves. */
export function assignPaths(pens: PenAssignment[], name: string, selection: Set<number>): PenAssignment[] {
  const label = name.trim();
  if (!label || selection.size === 0) return pens;
  const previous = pens.find((pen) => pen.name === label);
  const indices = [...new Set([...(previous?.indices ?? []), ...selection])].sort((a, b) => a - b);
  const next = pens.map((pen) => pen.name === label
    ? { name: label, indices }
    : { ...pen, indices: pen.indices.filter((index) => !selection.has(index)) })
    .filter((pen) => pen.indices.length > 0);
  return previous ? next : [...next, { name: label, indices }];
}

export function renamePen(pens: PenAssignment[], from: string, to: string): PenAssignment[] {
  const name = to.trim();
  if (!name || pens.some((pen) => pen.name === name)) return pens;
  return pens.map((pen) => pen.name === from ? { ...pen, name } : pen);
}

export function togglePaths(selection: Set<number>, indices: number[], checked: boolean): Set<number> {
  const next = new Set(selection);
  for (const index of indices) {
    if (checked) next.add(index);
    else next.delete(index);
  }
  return next;
}

/** A UI-only selection boundary; it never changes physical placement. */
export type PathScope = "all" | `stroke:${string}` | `group:${string}`;

export function matchesPathScope(path: { stroke: string; groupId: string }, scope: PathScope): boolean {
  if (scope === "all") return true;
  if (scope.startsWith("stroke:")) return path.stroke === scope.slice(7);
  return path.groupId === scope.slice(6);
}

export function restrictPathSelection(paths: { stroke: string; groupId: string }[], selected: Set<number>, scope: PathScope): Set<number> {
  const next = new Set<number>();
  for (const index of selected) {
    if (paths[index] && matchesPathScope(paths[index], scope)) next.add(index);
  }
  return next.size === selected.size ? selected : next;
}
