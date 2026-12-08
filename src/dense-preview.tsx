import React, { useEffect, useRef } from "react";
import type { PlacedPath } from "./artwork.js";
import { previewInk } from "./artwork.js";
import { matchesPathScope, type PathScope } from "./pen-assignments.js";
import { type Plan, XYMotion } from "./planning.js";
import type { Vec2 } from "./vec.js";

export function DensePreview({ size, width, height, count, sourceCount, draw }: {
  size: Vec2; width: number; height: number; count: number; sourceCount?: number;
  draw: (ctx: CanvasRenderingContext2D, index: number) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const sx = size.x;
  const sy = size.y;
  useEffect(() => {
    const node = canvas.current;
    if (!node) return;
    const ctx = node.getContext("2d");
    if (!ctx || width <= 0 || height <= 0 || sx <= 0 || sy <= 0) return;
    // Bound raster memory even on a high-DPI screen at maximum zoom.
    const ratio = Math.min(window.devicePixelRatio || 1, 2, 4096/width, 4096/height, Math.sqrt(4000000/(width*height)));
    node.width = Math.max(1, Math.round(width*ratio));
    node.height = Math.max(1, Math.round(height*ratio));
    node.dataset.ready = "false";
    ctx.setTransform(node.width/sx, 0, 0, node.height/sy, 0, 0);
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    let index = 0;
    let frame = 0;
    let cancelled = false;
    const chunk = () => {
      if (cancelled) return;
      const start = performance.now();
      do { draw(ctx, index++); } while (index < count && performance.now()-start < 8);
      if (index < count) frame = requestAnimationFrame(chunk);
      else node.dataset.ready = "true";
    };
    if (count) frame = requestAnimationFrame(chunk);
    else node.dataset.ready = "true";
    return () => { cancelled = true; cancelAnimationFrame(frame); };
  }, [width, height, sx, sy, count, draw]);
  return <foreignObject x={0} y={0} width={sx} height={sy} pointerEvents="none">
    <canvas className="dense-preview" ref={canvas} data-path-count={count} data-source-count={sourceCount} aria-label="Dense artwork preview" />
  </foreignObject>;
}

export function artworkPainter(paths: PlacedPath[], strokeWidth: number, selected: Set<number> | undefined, scope: PathScope, selecting: boolean) {
  const inks = new Map<string, string>();
  return (ctx: CanvasRenderingContext2D, index: number) => {
    const path = paths[index];
    if (path.points.length < 2) return;
    let ink = inks.get(path.stroke);
    if (!ink) {
      ink = previewInk(path.stroke, value => CSS.supports("color", value)) ?? "#777777";
      inks.set(path.stroke, ink);
    }
    ctx.strokeStyle = ink;
    ctx.globalAlpha = selecting ? !matchesPathScope(path, scope) ? 0.06 : !selected?.has(path.sourceIndex) ? 0.18 : 1 : 1;
    ctx.lineWidth = strokeWidth;
    ctx.beginPath();
    ctx.moveTo(path.points[0].x,path.points[0].y);
    for (let i=1;i<path.points.length;i++) ctx.lineTo(path.points[i].x,path.points[i].y);
    ctx.stroke();
  };
}

export function motionPainter(plan: Plan, stepsPerMm: number, strokeWidth: number, palette: (value: number) => string) {
  const motions = plan.motions.filter((motion): motion is XYMotion => motion instanceof XYMotion);
  return { count: motions.length, draw: (ctx: CanvasRenderingContext2D,index:number) => {
    const motion=motions[index];
    if (!motion.length) return;
    ctx.globalAlpha=1;
    ctx.strokeStyle=index%2===0 ? "rgba(0,0,0,0.3)" : palette(1-index/motions.length);
    ctx.lineWidth=(index%2===0 ? 0.5 : strokeWidth)/stepsPerMm;
    ctx.beginPath();
    ctx.moveTo(motion.p1x(0)/stepsPerMm,motion.p1y(0)/stepsPerMm);
    for(let i=1;i<motion.length;i++) ctx.lineTo(motion.p1x(i)/stepsPerMm,motion.p1y(i)/stepsPerMm);
    ctx.lineTo(motion.p2x(motion.length-1)/stepsPerMm,motion.p2y(motion.length-1)/stepsPerMm);
    ctx.stroke();
  }};
}
