import type { Path } from "flatten-svg";
import type { ManualPlacement, PlanOptions } from "./planning.js";
import { cropToMargins, scaleToPaperTransform } from "./util.js";
import { type Vec2, vmul, vrot } from "./vec.js";

// CSS absolute lengths: 96 SVG px per inch, 25.4 mm per inch.
const mmPerSvgUnit = 25.4 / 96;

export interface PlacedPath extends Path {
  sourceIndex: number;
  fragmentIndex: number;
}

export function artworkBounds(points: Vec2[][]) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const line of points) {
    for (const p of line) {
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return null;
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
  }
  return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null;
}

type Bounds = NonNullable<ReturnType<typeof artworkBounds>>;
const sourceExtentCache = new WeakMap<Path[], { key: string; bounds: Bounds | null }>();

/** Scan the full source once per rotation, without allocating transformed arrays.
 * Fit retains the original comparison-based extent semantics; Manual rejects
 * non-finite coordinates, as before. */
function sourceExtent(paths: Path[], key: string, transform: (point: Vec2) => Vec2, strict: boolean): Bounds | null {
  const previous = sourceExtentCache.get(paths);
  if (previous?.key === key) return previous.bounds;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const path of paths) {
    for (const raw of path.points) {
      const p = transform(raw);
      if (strict && (!Number.isFinite(p.x) || !Number.isFinite(p.y))) {
        sourceExtentCache.set(paths, { key, bounds: null });
        return null;
      }
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  }
  const bounds = strict && !Number.isFinite(minX) ? null : { minX, minY, maxX, maxY };
  sourceExtentCache.set(paths, { key, bounds });
  return bounds;
}

function sourceMmPoint(point: Vec2, rotation: number): Vec2 {
  return vrot(vmul(point, mmPerSvgUnit), { x: 0, y: 0 }, rotation);
}

function sourceMmBounds(paths: Path[], rotation: number): Bounds | null {
  return sourceExtent(paths, `manual:${rotation}`, (point) => sourceMmPoint(point, rotation), true);
}

function validPlacement(p: ManualPlacement): boolean {
  return Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.scale) && p.scale > 0;
}

/** X/Y anchor the rotated artwork bounding box, not the SVG document origin. */
export function manualDimensions(paths: Path[], options: PlanOptions) {
  const bounds = sourceMmBounds(paths, options.rotateDrawing);
  const scale = options.manualPlacement?.scale ?? 1;
  if (!bounds || !Number.isFinite(scale) || scale <= 0) return null;
  return { x: (bounds.maxX - bounds.minX) * scale, y: (bounds.maxY - bounds.minY) * scale };
}

export function centerManual(paths: Path[], options: PlanOptions, axis: "x" | "y" | "both"): ManualPlacement {
  const current = options.manualPlacement ?? { x: 0, y: 0, scale: 1 };
  const size = manualDimensions(paths, options);
  if (!size) return current;
  return {
    ...current,
    x: axis === "y" ? current.x : (options.paperSize.size.x - size.x) / 2,
    y: axis === "x" ? current.y : (options.paperSize.size.y - size.y) / 2,
  };
}

/** Preserve the fitted artwork's position and scale when entering Manual. */
export function startManual(paths: Path[], options: PlanOptions): ManualPlacement {
  const source = sourceMmBounds(paths, options.rotateDrawing);
  const fitted = artworkBounds(placeArtwork(paths, { ...options, manualPlacement: undefined, layerMode: "all" }).map((p) => p.points));
  if (!source || !fitted) return { x: 0, y: 0, scale: 1 };
  const width = source.maxX - source.minX;
  const height = source.maxY - source.minY;
  const scale = options.fitPage
    ? width > 0 ? (fitted.maxX - fitted.minX) / width : height > 0 ? (fitted.maxY - fitted.minY) / height : 1
    : 1;
  return { x: fitted.minX, y: fitted.minY, scale: Number.isFinite(scale) && scale > 0 ? scale : 1 };
}

function inside(p: Vec2, area: Vec2): boolean {
  return Number.isFinite(p.x) && Number.isFinite(p.y) && p.x >= 0 && p.y >= 0 && p.x <= area.x && p.y <= area.y;
}

function validArea(area: Vec2 | undefined): area is Vec2 {
  return !!area && Number.isFinite(area.x) && Number.isFinite(area.y) && area.x > 0 && area.y > 0;
}

export function manualPlacementError(paths: Path[], options: PlanOptions, prepared?: PreparedArtwork): string | null {
  if (!options.manualPlacement) return null;
  if (!validPlacement(options.manualPlacement)) return "Enter finite X/Y and a positive scale.";
  if (!validArea(options.paperSize.size)) return "Invalid paper dimensions.";
  const source = sourceMmBounds(paths, options.rotateDrawing);
  const p = options.manualPlacement;
  const bounds = prepared ? prepared.bounds : source ? {
    minX: p.x, minY: p.y,
    maxX: p.x + (source.maxX - source.minX) * p.scale,
    maxY: p.y + (source.maxY - source.minY) * p.scale,
  } : null;
  if (!bounds) return "No valid artwork geometry.";
  const min = { x: bounds.minX, y: bounds.minY };
  const max = { x: bounds.maxX, y: bounds.maxY };
  if (!inside(min, options.paperSize.size) || !inside(max, options.paperSize.size)) return "Artwork is outside the paper. Nothing will be clipped.";
  if (!inside(options.penHome, options.paperSize.size)) return "Pen home is outside the paper.";
  return null;
}

/** Shared paper-space geometry, in mm, before path optimization. */
export function placeArtwork(inPaths: Path[], options: PlanOptions): PlacedPath[] {
  if (inPaths.length === 0) return [];
  let transform: (point: Vec2) => Vec2;
  if (options.manualPlacement) {
    const p = options.manualPlacement;
    const bounds = sourceMmBounds(inPaths, options.rotateDrawing);
    if (!bounds || !validPlacement(p)) return [];
    transform = (raw) => {
      const point = sourceMmPoint(raw, options.rotateDrawing);
      return { x: p.x + (point.x - bounds.minX) * p.scale, y: p.y + (point.y - bounds.minY) * p.scale };
    };
  } else {
    const center = vmul({ x: options.paperSize.size.x / 2, y: options.paperSize.size.y / 2 }, 1 / mmPerSvgUnit);
    const rotate = (point: Vec2) => vrot(point, center, options.rotateDrawing);
    if (options.fitPage) {
      // Fit bounds always include all source paths, even when only one ink is selected.
      const bounds = sourceExtent(inPaths, `fit:${options.rotateDrawing}:${center.x}:${center.y}`, rotate, false);
      if (!bounds) return [];
      const fit = scaleToPaperTransform({ x: bounds.minX, y: bounds.minY }, { x: bounds.maxX, y: bounds.maxY }, options.paperSize, options.marginMm);
      transform = (point) => fit(rotate(point));
    } else {
      transform = (point) => vmul(rotate(point), mmPerSvgUnit);
    }
  }

  return inPaths.flatMap((path, sourceIndex) => {
    if (options.layerMode === "group" && !options.selectedGroupLayers.has(path.groupId)) return [];
    if (options.layerMode === "stroke" && !options.selectedStrokeLayers.has(path.stroke)) return [];
    if (options.layerMode === "path" && !options.selectedPathIndices?.has(sourceIndex)) return [];
    // Transform only selected paths; optimizer inputs are fresh independent arrays.
    const points = path.points.map(transform);
    // Clip each source path separately so splits and removals never shift layer identity.
    const fragments =
      !options.manualPlacement && !options.fitPage && options.cropToMargins
        ? cropToMargins([points], options.paperSize, options.marginMm)
        : [points];
    return fragments.map((fragment, fragmentIndex) => ({ ...path, points: fragment, sourceIndex, fragmentIndex }));
  });
}

/** Distinct source strokes for a layer, including mixed-color groups. */
export function layerStrokes(paths: Path[], mode: PlanOptions["layerMode"], layer: string): string[] {
  return [...new Set(paths.filter((p) => (mode === "group" ? p.groupId : p.stroke) === layer).map((p) => p.stroke))];
}

/** Unsupported paints are represented as neutral ink, not silently omitted from the physical plot. */
export function previewInk(stroke: string | undefined, supportsColor: (value: string) => boolean): string | null {
  const value = stroke?.trim();
  if (!value || /^(none|transparent|currentcolor|inherit|initial|unset|revert(?:-layer)?)$/i.test(value)) return null;
  if (/^(url|var)\s*\(/i.test(value)) return null;
  return supportsColor(value) ? value : null;
}

/** Placement-only cache for immutable imported artwork. Selection and tooling
 * settings do not change coordinates. Only one placement per document is kept.
 * Never pass cached arrays to path optimizers, which may mutate their inputs. */
export interface PreparedArtwork {
  paths: PlacedPath[];
  bounds: ReturnType<typeof artworkBounds>;
}
const preparedCache = new WeakMap<Path[], { key: string; artwork: PreparedArtwork }>();

export function prepareArtwork(paths: Path[], options: PlanOptions): PreparedArtwork {
  const key = JSON.stringify([
    options.paperSize.size.x, options.paperSize.size.y, options.marginMm,
    options.fitPage, options.cropToMargins, options.rotateDrawing,
    options.manualPlacement?.x, options.manualPlacement?.y, options.manualPlacement?.scale,
  ]);
  const previous = preparedCache.get(paths);
  if (previous?.key === key) return previous.artwork;
  const placed = placeArtwork(paths, { ...options, layerMode: "all" });
  const artwork = { paths: placed, bounds: artworkBounds(placed.map((path) => path.points)) };
  preparedCache.set(paths, { key, artwork });
  return artwork;
}

export function selectPreparedArtwork(artwork: PreparedArtwork, options: PlanOptions): PlacedPath[] {
  if (options.layerMode === "all") return artwork.paths;
  return artwork.paths.filter((path) =>
    options.layerMode === "group" ? options.selectedGroupLayers.has(path.groupId)
      : options.layerMode === "stroke" ? options.selectedStrokeLayers.has(path.stroke)
      : !!options.selectedPathIndices?.has(path.sourceIndex));
}

const previewPathStrings = new WeakMap<PlacedPath, string>();
/** Build each SVG path string only once for a given prepared placement. */
export function artworkPathData(path: PlacedPath): string {
  const previous = previewPathStrings.get(path);
  if (previous !== undefined) return previous;
  const data = path.points.map(({ x, y }, i) => `${i === 0 ? "M" : "L"}${x} ${y}`).join(" ");
  previewPathStrings.set(path, data);
  return data;
}

/** One pass over source paths, even when the SVG has thousands of groups. */
export function layerStrokeIndex(paths: Path[], mode: PlanOptions["layerMode"]): Map<string, string[]> {
  const sets = new Map<string, Set<string>>();
  for (const path of paths) {
    const key = mode === "group" ? path.groupId : path.stroke;
    const strokes = sets.get(key) ?? new Set<string>();
    strokes.add(path.stroke);
    sets.set(key, strokes);
  }
  return new Map([...sets].map(([key, strokes]) => [key, [...strokes]]));
}
