import { describe, expect, it } from "vitest";
import { hitArtworkPath } from "../preview-hit.js";
import type { PlacedPath } from "../artwork.js";

describe("dense preview hit testing", () => {
  it("resolves overlapping paths, clipping fragments and scope without changing source identity", () => {
    const path = (sourceIndex:number,stroke:string,groupId:string):PlacedPath => ({ sourceIndex, fragmentIndex:0, stroke, groupId, points:[{x:0,y:0},{x:10,y:0}] });
    const paths = [path(4,"red","one"),path(8,"black","two")];
    expect(hitArtworkPath(paths,{x:5,y:0.1},0.2,"all")).toBe(8);
    expect(hitArtworkPath(paths,{x:5,y:0.1},0.2,"stroke:red")).toBe(4);
    expect(hitArtworkPath(paths,{x:5,y:0.1},0.2,"group:one")).toBe(4);
    expect(hitArtworkPath(paths,{x:5,y:1},0.2,"all")).toBeNull();
  });
});
