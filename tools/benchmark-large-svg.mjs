// Repeatable, hardware-free browser benchmark. Requires playwright-core and Chrome.
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { createReadStream, statSync, openSync, writeSync, closeSync } from "node:fs";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import { performance } from "node:perf_hooks";

const require = createRequire(join(process.env.UI_TEST_MODULES || process.cwd(), "package.json"));
const { chromium } = require("playwright-core");
const root = resolve(process.env.WHITEAXE_UI_DIR || "dist/ui");
const mb = Number(process.env.WHITEAXE_BENCH_MB || 2);
const pointsPerPath = Number(process.env.WHITEAXE_BENCH_POINTS || 100);
const targetPaths = process.env.WHITEAXE_BENCH_PATHS ? Number(process.env.WHITEAXE_BENCH_PATHS) : null;
const label = process.env.WHITEAXE_BENCH_LABEL || "default";
if (!/^[a-zA-Z0-9_-]+$/.test(label) || (targetPaths !== null && (!Number.isInteger(targetPaths) || targetPaths < 1 || targetPaths > 500000 || targetPaths * pointsPerPath > 10000000))) throw new Error("Invalid benchmark path count or label.");
const timeout = Number(process.env.WHITEAXE_BENCH_TIMEOUT_MS || 180000);
if (!Number.isFinite(mb) || mb <= 0 || mb > 200 || !Number.isInteger(pointsPerPath) || pointsPerPath < 2 || pointsPerPath > 10000 || !Number.isFinite(timeout) || timeout < 1000) throw new Error("Invalid benchmark configuration.");
const temp = await mkdtemp(join(tmpdir(), "whiteaxe-bench-"));
const source = process.env.WHITEAXE_BENCH_FILE ? resolve(process.env.WHITEAXE_BENCH_FILE) : join(temp, "large-artwork.svg");
let count = 0;
const mime = { ".html": "text/html", ".js": "application/javascript", ".css": "text/css", ".svg": "image/svg+xml" };
const server = createServer((req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    const file = resolve(root, "." + (url.pathname === "/" ? "/index.html" : decodeURIComponent(url.pathname)));
    if (!file.startsWith(root + sep)) { res.writeHead(403).end(); return; }
    const size = statSync(file).size;
    res.writeHead(200, { "Content-Type": mime[extname(file)] || "application/octet-stream", "Content-Length": size });
    createReadStream(file).pipe(res);
  } catch { res.writeHead(404).end(); }
});
let browser;
const results = { targetMB: targetPaths === null ? mb : null, targetPaths, label, pointsPerPath, file: process.env.WHITEAXE_BENCH_FILE ? "user SVG" : "synthetic", timingsMs: {}, heapSamples: {}, console: [], errors: [] };
try {
  if (!process.env.WHITEAXE_BENCH_FILE) {
    const fd = openSync(source, "w");
    try {
      let bytes = writeSync(fd, '<svg xmlns="http://www.w3.org/2000/svg" width="297mm" height="210mm" viewBox="0 0 297 210" fill="none">\n');
      const colors = ["#283040", "#ad4e39", "#4579a2", "#ac903b"];
      while (targetPaths === null ? bytes < mb * 1000000 : count < targetPaths) {
        const x = 5 + (count % 2800) / 10;
        const y = 5 + (Math.floor(count / 2800) % 1900) / 10;
        const coords = Array.from({ length: pointsPerPath }, (_, j) => {
          const px = (x + (j % 7) * 0.035).toFixed(6);
          const py = (y + Math.sin(j * 0.41 + count) * 0.15).toFixed(6);
          return (j ? "L" : "M") + px + " " + py;
        }).join(" ");
        bytes += writeSync(fd, '<path stroke="' + colors[count % 4] + '" d="' + coords + '"/>\n');
        count++;
      }
      writeSync(fd, "</svg>");
    } finally { closeSync(fd); }
  }
  results.bytes = statSync(source).size;
  results.generatedPaths = count || null;
  results.generatedPoints = count ? count * pointsPerPath : null;
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = "http://127.0.0.1:" + server.address().port;
  browser = await chromium.launch({ channel: "chrome", headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.route("**/*", route => route.request().url().startsWith(origin + "/") ? route.continue() : route.abort());
  await context.addInitScript(() => {
    Object.defineProperty(navigator, "serial", { value: { getPorts: async () => [], requestPort: async () => { throw new Error("No hardware access in benchmark"); } }, configurable: true });
    window.whiteaxeBenchLongTasks = [];
    if (PerformanceObserver.supportedEntryTypes.includes("longtask")) {
      new PerformanceObserver(list => {
        for (const entry of list.getEntries()) window.whiteaxeBenchLongTasks.push(entry.duration);
      }).observe({ type: "longtask", buffered: true });
    }
  });
  const page = await context.newPage();
  await page.routeWebSocket("**/chat", () => {});
  page.setDefaultTimeout(timeout);
  page.on("pageerror", error => results.errors.push(error.message));
  page.on("console", message => {
    if (/cached plan|sorting paths|joining nearby paths|planning pen motions|posting to worker|deserializing|serializing/.test(message.text())) results.console.push(message.text());
  });
  const cdp = await context.newCDPSession(page);
  await cdp.send("Performance.enable");
  const sample = async (label) => {
    const { metrics } = await cdp.send("Performance.getMetrics");
    results.heapSamples[label] = Object.fromEntries(metrics.filter(m => ["JSHeapUsedSize", "JSHeapTotalSize", "Nodes"].includes(m.name)).map(m => [m.name, m.value]));
  };
  const measure = async (label, action) => {
    const t = performance.now();
    await action();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    results.timingsMs[label] = Math.round(performance.now() - t);
    await sample(label);
  };
  const idle = async () => {
    await page.locator(".preview-loader").waitFor({ state: "hidden" });
    await page.locator(".dense-preview:not([data-ready=true])").waitFor({ state: "hidden" });
    if (await page.locator(".placement-error").count()) throw new Error(await page.locator(".placement-error").first().innerText());
  };
  await page.goto(origin, { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Upload SVG" }).waitFor();
  await sample("empty");
  await measure("importAndPlan", async () => {
    await page.locator('input[type="file"]').setInputFiles(source);
    await page.locator(".file-name").filter({ hasText: /\.svg/i }).waitFor();
    await page.locator(".preview > svg:first-child path[data-source-index], .dense-preview").first().waitFor({ state: "attached" });
    await idle();
    await page.waitForFunction(() => document.querySelector(".section-body__plot .duration strong")?.textContent !== "-");
  });
  const canvas = page.locator(".dense-preview");
  results.renderer = await canvas.count() ? "canvas" : "svg";
  results.previewPaths = results.renderer === "canvas" ? Number(await canvas.getAttribute("data-path-count")) : await page.locator(".preview > svg:first-child path[data-source-index]").count();
  results.previewSourcePaths = results.renderer === "canvas" ? null : await page.locator(".preview > svg:first-child path[data-source-index]").evaluateAll(paths => new Set(paths.map(p => p.dataset.sourceIndex)).size);
  const layer = page.locator(".layer-row input").first();
  if (await layer.count() && await page.locator(".layer-row input").count() > 1) {
    await measure("filterAndReplan", async () => { await layer.uncheck(); await idle(); });
    await measure("restoreAndReplan", async () => { await layer.check(); await idle(); });
  }
  await measure("technicalPreview", async () => { await page.locator(".preview-mode-toggle select").selectOption("plot"); await idle(); });
  await measure("artworkPreview", async () => { await page.locator(".preview-mode-toggle select").selectOption("artwork"); await idle(); });
  const tasks = await page.evaluate(() => window.whiteaxeBenchLongTasks);
  results.longTasks = { count: tasks.length, totalMs: Math.round(tasks.reduce((a,b) => a+b, 0)), maxMs: Math.round(tasks.reduce((a,b) => Math.max(a,b),0)) };
  if (results.errors.length) throw new Error(results.errors.join("; "));
  results.status = "ok";
} catch (error) {
  results.status = "failed";
  results.errors.push(String(error));
  process.exitCode = 1;
} finally {
  await mkdir("ui-test-results", { recursive: true });
  await writeFile(join("ui-test-results", label === "default" ? "large-svg-benchmark.json" : `large-svg-benchmark-${label}.json`), JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));
  await browser?.close();
  if (server.listening) await new Promise(resolve => server.close(resolve));
  await rm(temp, { recursive: true, force: true });
}
