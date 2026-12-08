import type { Path } from "flatten-svg";
import { describe, expect, it } from "vitest";
import { manualPlacementError, prepareArtwork, selectPreparedArtwork, artworkPathData, layerStrokeIndex, layerStrokes, placeArtwork, previewInk } from "../artwork.js";
import { replan } from "../massager.js";
import { PaperSize } from "../paper-size.js";
import { defaultPlanOptions, type PlanOptions } from "../planning.js";
import { cropToMargins, scaleToPaper } from "../util.js";
import { vmul, vrot } from "../vec.js";

const makePath = (stroke: string, groupId: string, coordinates: [number, number][]): Path => ({
  stroke,
  groupId,
  points: coordinates.map(([x, y]) => ({ x, y })),
});
const options: PlanOptions = {
  ...defaultPlanOptions,
  paperSize: new PaperSize({ x: 100, y: 100 }),
  marginMm: 5,
  fitPage: false,
  cropToMargins: true,
  layerMode: "all",
  sortPaths: false,
  pathJoinRadius: 0,
};
const red = makePath("#ff0000", "mixed", [[50, 50], [500, 60], [50, 100]]);
const blue = makePath("#0000ff", "mixed", [[80, 160], [180, 160]]);
const white = makePath("#ffffff", "other", [[80, 200], [180, 200]]);
const outside = makePath("#00ff00", "outside", [[500, 500], [600, 600]]);

describe("artwork paper geometry", () => {
  it("retains source identity when clipping splits and removes paths", () => {
    const result = placeArtwork([red, blue, outside, white], options);
    expect(result.map((p) => [p.sourceIndex, p.fragmentIndex, p.stroke])).toEqual([
      [0, 0, red.stroke],
      [0, 1, red.stroke],
      [1, 0, blue.stroke],
      [3, 0, white.stroke],
    ]);
  });

  it("selects the correct stroke after clipping and uses it in the actual plan", () => {
    const selected: PlanOptions = { ...options, layerMode: "stroke", selectedStrokeLayers: new Set([blue.stroke]) };
    expect(placeArtwork([red, blue, outside, white], selected).map((p) => p.stroke)).toEqual([blue.stroke]);
    expect(replan([red, blue, outside, white], selected).toTransferable()).toEqual(
      replan([blue], { ...options, layerMode: "all" }).toTransferable(),
    );
  });

  it("keeps the same fit coordinates when a layer is hidden", () => {
    const paths = [red, blue, white];
    const all = placeArtwork(paths, { ...options, fitPage: true });
    const selected = placeArtwork(paths, {
      ...options,
      fitPage: true,
      layerMode: "stroke",
      selectedStrokeLayers: new Set([white.stroke]),
    });
    expect(selected).toEqual(all.filter((p) => p.stroke === white.stroke));
  });

  it("retains both colors for a selected group and excludes other groups", () => {
    const selected = placeArtwork([red, blue, white], {
      ...options,
      layerMode: "group",
      selectedGroupLayers: new Set(["mixed"]),
    });
    expect([...new Set(selected.map((p) => p.stroke))]).toEqual([red.stroke, blue.stroke]);
    expect(layerStrokes([red, blue, white, red], "group", "mixed")).toEqual([red.stroke, blue.stroke]);
  });

  it("converts original CSS pixels into millimetres", () => {
    const source = makePath("black", "", [[0, 0], [96, 96]]);
    const [path] = placeArtwork([source], { ...options, cropToMargins: false });
    expect(path.points[1].x).toBeCloseTo(25.4);
    expect(path.points[1].y).toBeCloseTo(25.4);
  });

  it("handles empty artwork and layer selection", () => {
    expect(placeArtwork([], options)).toEqual([]);
    expect(placeArtwork([red], { ...options, layerMode: "stroke", selectedStrokeLayers: new Set() })).toEqual([]);
  });
});

describe("preview ink", () => {
  const supports = (value: string) => ["#ffffff", "red", "rgb(1, 2, 3)"].includes(value);
  it("preserves white and supported CSS colors", () => {
    expect(previewInk("#ffffff", supports)).toBe("#ffffff");
    expect(previewInk(" red ", supports)).toBe("red");
    expect(previewInk("rgb(1, 2, 3)", supports)).toBe("rgb(1, 2, 3)");
  });
  it("returns an unknown paint for missing or unsupported strokes", () => {
    for (const value of [undefined, "", "none", "currentColor", "url(#gradient)", "var(--ink)", "nonsense"]) {
      expect(previewInk(value, supports)).toBeNull();
    }
  });
});

describe("prepared artwork cache", () => {
  it("reuses placement across selection and tooling changes and preserves exact coordinates", () => {
    const paths = [red, { ...red, stroke: "blue", groupId: "other" }];
    for (const mode of [
      { ...options, fitPage: true },
      { ...options, fitPage: false, cropToMargins: true },
      { ...options, fitPage: false, cropToMargins: false },
      { ...options, manualPlacement: { x: 10, y: 10, scale: 0.5 }, rotateDrawing: 90 },
    ]) {
      const first = prepareArtwork(paths, mode);
      const selected: PlanOptions = { ...mode, layerMode: "stroke", selectedStrokeLayers: new Set(["blue"]), penDownHeight: 55 };
      expect(prepareArtwork(paths, selected)).toBe(first);
      expect(selectPreparedArtwork(first, selected)).toEqual(placeArtwork(paths, selected));
      const custom: PlanOptions = { ...selected, layerMode: "path", selectedPathIndices: new Set([0]) };
      expect(selectPreparedArtwork(first, custom)).toEqual(placeArtwork(paths, custom));
      expect(artworkPathData(first.paths[0])).toBe(first.paths[0].points.map(({ x, y }, i) => `${i === 0 ? "M" : "L"}${x} ${y}`).join(" "));
      expect(prepareArtwork(paths, { ...mode, rotateDrawing: mode.rotateDrawing + 90 })).not.toBe(first);
    }
    expect(layerStrokeIndex(paths, "stroke")).toEqual(new Map([[red.stroke, [red.stroke]], ["blue", ["blue"]]]));
  });
});

describe("selected-only transformation", () => {
  it("matches the original full-transform arithmetic exactly across rotations and placement modes", () => {
    const paths = [red, blue, outside, white];
    const mm = 25.4 / 96;
    for (const angle of [0, 90, 180, 270, 37]) {
      for (const fitPage of [true, false]) {
        for (const cropToMarginsFlag of [true, false]) {
          const opts: PlanOptions = { ...options, fitPage, cropToMargins: cropToMarginsFlag, rotateDrawing: angle, layerMode: "stroke", selectedStrokeLayers: new Set([red.stroke, white.stroke]) };
          const center = vmul({ x: opts.paperSize.size.x / 2, y: opts.paperSize.size.y / 2 }, 1 / mm);
          const rotated = paths.map(p => p.points.map(point => vrot(point, center, angle)));
          const all = fitPage ? scaleToPaper(rotated, opts.paperSize, opts.marginMm) : rotated.map(line => line.map(point => vmul(point, mm)));
          const expected = paths.flatMap((path, sourceIndex) => {
            if (!opts.selectedStrokeLayers.has(path.stroke)) return [];
            const fragments = !fitPage && cropToMarginsFlag ? cropToMargins([all[sourceIndex]], opts.paperSize, opts.marginMm) : [all[sourceIndex]];
            return fragments.map((points, fragmentIndex) => ({ ...path, points, sourceIndex, fragmentIndex }));
          });
          expect(placeArtwork(paths, opts)).toEqual(expected);
        }
      }
      const manual: PlanOptions = { ...options, rotateDrawing: angle, manualPlacement: { x: 12, y: 13, scale: 0.25 }, layerMode: "path", selectedPathIndices: new Set([1]) };
      const rotated = paths.map(path => path.points.map(point => vrot(vmul(point, mm), { x: 0, y: 0 }, angle)));
      const minX = Math.min(...rotated.flat().map(point => point.x));
      const minY = Math.min(...rotated.flat().map(point => point.y));
      const expected = rotated[1].map(point => ({ x: 12 + (point.x - minX) * 0.25, y: 13 + (point.y - minY) * 0.25 }));
      expect(placeArtwork(paths, manual)[0].points).toEqual(expected);
      expect(manualPlacementError(paths, manual)).toBe(manualPlacementError(paths, manual, prepareArtwork(paths, manual)));
    }
  });
  it("returns independent point arrays on repeated worker calculations", () => {
    const paths = [red, blue];
    const opts: PlanOptions = { ...options, fitPage: true };
    const first = placeArtwork(paths, opts);
    const expected = placeArtwork(paths, opts);
    first[0].points[0].x = -999;
    expect(placeArtwork(paths, opts)).toEqual(expected);
  });
});
