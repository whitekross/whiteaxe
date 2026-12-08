// Whiteaxe browser smoke test. No hardware or external web services.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { extname, join, resolve, sep } from "node:path";

const require = createRequire(join(process.env.UI_TEST_MODULES || process.cwd(), "package.json"));
const { chromium } = require("playwright-core");
const root = resolve("dist/ui");
const output = resolve("ui-test-results");
await mkdir(output, { recursive: true });

const mime = {
  ".html": "text/html",
  ".js": "application/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".json": "application/json",
};
const server = createServer(async (req, res) => {
  try {
    const path = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
    const file = resolve(root, "." + (path === "/" ? "/index.html" : path));
    if (!file.startsWith(root + sep)) {
      res.writeHead(403).end();
      return;
    }
    const content = await readFile(file);
    res.writeHead(200, { "Content-Type": mime[extname(file)] || "application/octet-stream" });
    res.end(content);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const origin = "http://127.0.0.1:" + server.address().port;
let browser;
let page;
const errors = [];
const checks = [];
const artwork = ".preview > svg:first-child > g > path";
const snapshot = () => page.locator(artwork).evaluateAll((paths) =>
  paths.map((p) => ({ d: p.getAttribute("d"), stroke: getComputedStyle(p).stroke })),
);
const waitForPaths = (count) => page.waitForFunction(
  ({ selector, count }) => document.querySelectorAll(selector).length === count,
  { selector: artwork, count },
);
const idle = () => page.locator(".preview-loader").waitFor({ state: "hidden" });
const pass = (name) => { checks.push(name); console.log("PASS " + name); };

try {
  // Ubuntu GitHub-hosted runners already contain Google Chrome.
  browser = await chromium.launch({ channel: "chrome", headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1050 }, deviceScaleFactor: 1 });
  // Keep the test offline and ensure no USB connection can be made.
  await context.route("**/*", (route) => {
    const url = route.request().url();
    return url.startsWith(origin + "/") ? route.continue() : route.abort();
  });
  await context.addInitScript(() => {
    Object.defineProperty(navigator, "serial", {
      value: {
        getPorts: async () => [],
        requestPort: async () => { throw new Error("Hardware access forbidden during UI tests"); },
      },
      configurable: true,
    });
  });
  page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  page.setDefaultTimeout(15000);
  if (process.env.WHITEAXE_LIVE_TEST === "1") {
    let socket;
    const requests = [];
    const receipts = new Map();
    let failStatusOnce = false;
    await page.routeWebSocket("**/chat", (ws) => {
      socket = ws;
      ws.send(JSON.stringify({ c: "dev", p: { path: "/dev/ttyMOCK", hardware: "v3" } }));
    });
    await page.route(/\/plot\/status\?plotId=/, async (route) => {
      if (failStatusOnce) { failStatusOnce = false; await route.abort(); return; }
      const plotId = new URL(route.request().url()).searchParams.get("plotId");
      const status = receipts.get(plotId);
      await route.fulfill({ status: status ? 200 : 404, json: { plotId, status: status || "unknown" } });
    });
    await page.route(/\/plot(?:\?.*)?$/, async (route) => {
      assert.equal(route.request().method(), "POST");
      assert.equal(new URL(route.request().url()).searchParams.get("requireDevice"), "1");
      const plotId = new URL(route.request().url()).searchParams.get("plotId");
      assert.match(plotId, /^[a-f0-9]{32}$/);
      assert.equal(receipts.has(plotId), false);
      receipts.set(plotId, "running");
      requests.push(route.request().postDataJSON());
      await route.fulfill({ status: 200, body: "" });
    });
    await page.goto(origin, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "Upload SVG" }).waitFor();
    for (let attempt = 0; attempt < 50; attempt++) {
      socket?.send(JSON.stringify({ c: "dev", p: { path: "/dev/ttyMOCK", hardware: "v3" } }));
      if ((await page.locator(".connection-status").innerText()).includes("Connected")) break;
      await page.waitForTimeout(100);
    }
    assert.match(await page.locator(".connection-status").innerText(), /Connected/);
    await page.locator('input[type="file"]').setInputFiles("docs/calibration/02-alignment-30mm.svg");
    await page.locator(".drag-target").waitFor({ state: "hidden" });
    await idle();
    await page.locator(".placement-controls select").selectOption("fit");
    await idle();
    await page.locator(".ink-settings > summary").click();
    await page.getByLabel("Selection mode").selectOption("stroke");
    await idle();
    const full = await snapshot();
    const start = page.getByRole("button", { name: "Start multicolor plot", exact: true });
    assert.equal(await page.getByRole("button", { name: "Plot", exact: true }).count(), 0);
    assert.equal(await start.isEnabled(), true);
    await page.locator(".placement-controls select").selectOption("original");
    await idle();
    assert.equal(await start.isEnabled(), true);
    await page.locator(".placement-controls select").selectOption("fit");
    await idle();
    const firstInk = await page.locator(".ink-queue .ink-row").first().locator(".layer-swatch").evaluate(el => getComputedStyle(el).backgroundColor);
    const firstRequest = page.waitForRequest(req => new URL(req.url()).pathname === "/plot");
    await start.click();
    await firstRequest;
    await page.getByText("Plotting this ink.", { exact: false }).waitFor();
    assert.equal(requests.length, 1);
    assert.deepEqual(await snapshot(), full.filter(p => p.stroke === firstInk));
    assert.equal(await page.getByRole("button", { name: "Plot", exact: true }).count(), 0);
    // A stale WebSocket completion must not advance the receipt-controlled job.
    socket.send(JSON.stringify({ c: "finished", p: { plotId: [...receipts.keys()][0] } }));
    await page.waitForTimeout(1200);
    assert.equal(await page.getByText("Change pen", { exact: true }).count(), 0);
    failStatusOnce = true;
    await socket.close();
    await page.getByText("Connection lost.", { exact: false }).waitFor();
    receipts.set([...receipts.keys()][0], "finished");
    // No WebSocket finish event is delivered for this actual completion.
    await page.getByText("Change pen", { exact: true }).waitFor();
    await idle();
    const nextInk = await page.locator(".ink-current .layer-swatch").evaluate(el => getComputedStyle(el).backgroundColor);
    assert.notEqual(nextInk, firstInk);
    assert.deepEqual(await snapshot(), full.filter(p => p.stroke === nextInk));
    assert.equal(requests.length, 1, "no automatic second plot");
    await page.screenshot({ path: join(output, "13-change-pen.png"), fullPage: true });
    await page.getByRole("button", { name: "Continue", exact: true }).waitFor();
    // Delayed progress from the completed first color must not disable Continue.
    for (let attempt = 0; attempt < 80; attempt++) {
      if (await page.getByRole("button", { name: "Continue", exact: true }).isEnabled()) break;
      await page.waitForTimeout(100);
    }
    socket.send(JSON.stringify({ c: "progress", p: { plotId: [...receipts.keys()][0], motionIdx: 0 } }));
    await page.waitForTimeout(200);
    assert.equal(await page.getByRole("button", { name: "Continue", exact: true }).isEnabled(), true);
    const secondRequest = page.waitForRequest(req => new URL(req.url()).pathname === "/plot");
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await secondRequest;
    await page.getByText("Plotting this ink.", { exact: false }).waitFor();
    assert.equal(requests.length, 2);
    assert.notDeepEqual(requests[0], requests[1]);
    receipts.set([...receipts.keys()][1], "finished");
    await page.getByText("Sequence complete.", { exact: false }).waitFor();
    await page.getByRole("button", { name: "Close sequence", exact: true }).click();
    await idle();
    assert.deepEqual(await snapshot(), full);
    assert.equal(requests.length, 2);
    assert.equal(await page.getByRole("button", { name: "Plot", exact: true }).count(), 0);
    await page.locator(".ink-settings > summary").click();
    await page.getByRole("button", { name: "Plot", exact: true }).waitFor();
    assert.deepEqual(errors, []);
    pass("mock Node live: lost WebSocket completion and transient HTTP failure recover by exact receipt, explicit Continue, no duplicate plot");
  } else {
  await page.goto(origin, { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Upload SVG" }).waitFor();
  pass("application boots in WebSerial mode without hardware");
  await page.locator('input[type="file"]').setInputFiles("docs/whiteaxe-fixtures/colors-groups.svg");
  await waitForPaths(5);
  await idle();
  await page.locator(".drag-target").waitFor({ state: "hidden" });
  const original = await snapshot();
  const palette = [...new Set(original.map((p) => p.stroke))].sort();
  assert.deepEqual(palette, ["rgb(196, 62, 50)", "rgb(213, 163, 59)", "rgb(255, 255, 255)", "rgb(49, 84, 163)"].sort());
  pass("real SVG upload and four original stroke colors");
  assert.equal(await page.getByLabel("Selection mode").inputValue(), "stroke");
  await page.getByLabel("Selection mode").selectOption("group");
  await idle();
  const warm = page.locator(".layer-row").filter({ has: page.locator(".layer-name", { hasText: /^warm$/ }) });
  const cool = page.locator(".layer-row").filter({ has: page.locator(".layer-name", { hasText: /^cool$/ }) });
  assert.equal(await warm.locator(".layer-swatch").count(), 2);
  assert.equal(await cool.locator(".layer-swatch").count(), 2);
  const coolColors = await cool.locator(".layer-swatch").evaluateAll((nodes) => nodes.map(n => getComputedStyle(n).backgroundColor));
  assert.ok(coolColors.includes("rgb(255, 255, 255)"), "white swatch missing");
  pass("mixed group swatches and white ink indicator");
  await page.screenshot({ path: join(output, "01-artwork.png"), fullPage: true });
  await warm.getByRole("checkbox").uncheck();
  await waitForPaths(3);
  await idle();
  const remaining = await snapshot();
  assert.deepEqual(remaining, original.filter((p, i) => i >= 2), "hiding warm group changed remaining geometry");
  pass("group toggle preserves all remaining coordinates");
  await page.screenshot({ path: join(output, "02-group-hidden.png"), fullPage: true });
  await page.getByRole("button", { name: "None", exact: true }).click();
  await waitForPaths(0);
  await idle();
  assert.equal(await page.locator(".layer-row input:checked").count(), 0);
  await page.getByRole("button", { name: "All", exact: true }).click();
  await waitForPaths(5);
  await idle();
  assert.deepEqual(await snapshot(), original);
  pass("All and None restore the exact original placement");
  const mode = page.locator(".preview-mode-toggle select");
  await mode.selectOption("plot");
  await page.locator(".preview > svg:first-child > g[transform] > path").first().waitFor({ state: "attached" });
  await idle();
  await page.screenshot({ path: join(output, "03-plot.png"), fullPage: true });
  await mode.selectOption("artwork");
  await waitForPaths(5);
  assert.deepEqual(await snapshot(), original);
  pass("switch to the original motion preview and back");
  await page.locator(".advanced-settings > summary").click();
  await page.getByLabel("layer by group").uncheck();
  await idle();
  assert.equal(await page.locator(".layer-row").count(), 4);
  // Use computed style, not the source spelling of the SVG stroke.
  const whiteIndex = await page.locator(".layer-row").evaluateAll(rows =>
    rows.findIndex(row => [...row.querySelectorAll(".layer-swatch")].some(n => getComputedStyle(n).backgroundColor === "rgb(255, 255, 255)")),
  );
  assert.ok(whiteIndex >= 0);
  await page.locator(".layer-row").nth(whiteIndex).getByRole("checkbox").uncheck();
  await waitForPaths(4);
  await idle();
  assert.deepEqual(await snapshot(), original.filter(p => p.stroke !== "rgb(255, 255, 255)"));
  pass("stroke-based layer selection preserves remaining geometry");
  await page.screenshot({ path: join(output, "04-stroke-layers.png"), fullPage: true });
  await page.getByRole("button", { name: "All", exact: true }).click();
  await waitForPaths(5);
  await idle();
  const placement = page.locator(".placement-controls select");
  await placement.selectOption("manual");
  await idle();
  await page.locator(".placement-error").waitFor({ state: "hidden" });
  assert.equal(await page.getByLabel(/Machine travel [XY]/).count(), 0);
  const fitted = await snapshot();
  const points = (drawing) => drawing.flatMap(p => p.d.match(/-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/gi).map(Number));
  const near = (a, b, tolerance = 0.002) => assert.ok(Math.abs(a - b) <= tolerance, a + " != " + b);
  points(fitted).forEach((value, i) => near(value, points(original)[i]));
  pass("entering Manual preserves Fit placement without requiring machine travel");

  const x = page.getByLabel("X (mm)", { exact: true });
  const y = page.getByLabel("Y (mm)", { exact: true });
  const scale = page.getByLabel("Scale (%)", { exact: true });
  await scale.fill("100");
  await x.fill("30");
  await y.fill("40");
  await idle();
  await page.locator(".placement-error").waitFor({ state: "hidden" });
  const manual = await snapshot();
  const xy = points(manual);
  near(Math.min(...xy.filter((_, i) => i % 2 === 0)), 30);
  near(Math.min(...xy.filter((_, i) => i % 2 === 1)), 40);
  // Physical SVG import includes browser CTM and flattening precision. Allow 0.01 mm
  // only for this parser-to-physical-size assertion; placement invariants remain strict.
  near(Math.max(...xy.filter((_, i) => i % 2 === 0)) - 30, 70, 0.01);
  pass("manual X/Y and actual SVG physical scale");
  await page.getByRole("button", { name: "Center both", exact: true }).click();
  await idle();
  const centered = await snapshot();
  const bounds = points(centered);
  const xs = bounds.filter((_, i) => i % 2 === 0);
  const ys = bounds.filter((_, i) => i % 2 === 1);
  const sheet = page.locator(".manual-paper");
  const dimensions = (await sheet.getAttribute("viewBox")).split(" ").map(Number);
  near((Math.min(...xs) + Math.max(...xs)) / 2, dimensions[2] / 2);
  near((Math.min(...ys) + Math.max(...ys)) / 2, dimensions[3] / 2);
  pass("center both axes using full artwork bounds");

  const rect = await sheet.boundingBox();
  const beforeX = Number(await x.inputValue());
  const beforeY = Number(await y.inputValue());
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
  await page.mouse.down();
  await page.mouse.move(rect.x + rect.width / 2 + 10 * rect.width / dimensions[2], rect.y + rect.height / 2 + 5 * rect.height / dimensions[3], { steps: 5 });
  near(Number(await x.inputValue()), beforeX);
  await page.mouse.up();
  await idle();
  near(Number(await x.inputValue()), beforeX + 10, 0.5);
  near(Number(await y.inputValue()), beforeY + 5, 0.5);
  pass("pointer drag commits physical millimetres only on release");
  await page.screenshot({ path: join(output, "05-manual-placement.png"), fullPage: true });

  await x.fill("-10");
  await page.getByRole("alert").filter({ hasText: "outside the paper" }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Plot", exact: true }).isDisabled(), true);
  pass("off-paper placement is rejected without silent clipping");
  await page.screenshot({ path: join(output, "06-out-of-bounds.png"), fullPage: true });
  await placement.selectOption("original");
  await idle();
  assert.equal(await page.locator(".manual-paper").count(), 0);
  await placement.selectOption("fit");
  await waitForPaths(5);
  await idle();
  assert.deepEqual(await snapshot(), original);
  pass("Original and Fit remain available and Fit restores exact coordinates");
  assert.equal(await page.title(), "Whiteaxe Studio");
  assert.equal(await page.locator(".file-name").innerText(), "colors-groups.svg");
  const canvasBox = await page.locator(".canvas-workspace").boundingBox();
  const inspectorBox = await page.locator(".control-panel").boundingBox();
  assert.ok(canvasBox.x < inspectorBox.x, "inspector should be on the right");
  pass("Studio layout and loaded document name");
  const unchanged = await snapshot();
  const viewBefore = await page.locator(".preview > svg").first().boundingBox();
  await page.getByRole("button", { name: "Zoom in", exact: true }).click();
  const viewAfter = await page.locator(".preview > svg").first().boundingBox();
  assert.ok(viewAfter.width > viewBefore.width);
  assert.deepEqual(await snapshot(), unchanged);
  await page.getByRole("button", { name: "Pan", exact: true }).click();
  assert.equal(await page.getByRole("button", { name: "Pan", exact: true }).getAttribute("aria-pressed"), "true");
  const area = await page.locator(".preview-area").boundingBox();
  await page.mouse.move(area.x + area.width / 2, area.y + area.height / 2);
  await page.mouse.down();
  await page.mouse.move(area.x + area.width / 2 - 70, area.y + area.height / 2 - 40, { steps: 5 });
  await page.mouse.up();
  assert.ok(await page.locator(".preview-area").evaluate(el => el.scrollLeft > 0 || el.scrollTop > 0));
  assert.deepEqual(await snapshot(), unchanged);
  await page.getByRole("button", { name: "Fit view", exact: true }).click();
  await page.getByRole("button", { name: "Move", exact: true }).click();
  pass("zoom and pan change only the viewport");
  await page.getByRole("button", { name: "Toggle theme" }).click();
  assert.equal(await page.locator(".studio").getAttribute("data-theme"), "dark");
  assert.equal(await page.locator(".preview").evaluate(el => getComputedStyle(el).backgroundColor), "rgb(255, 255, 255)");
  assert.deepEqual(await snapshot(), unchanged);
  await page.screenshot({ path: join(output, "07-studio-dark.png"), fullPage: true });
  await page.getByRole("button", { name: "Toggle theme" }).click();
  assert.equal(await page.locator(".studio").getAttribute("data-theme"), "light");
  await page.screenshot({ path: join(output, "08-studio-light.png"), fullPage: true });
  pass("light and dark themes preserve white paper and artwork geometry");
  // Load a deterministic, original 144-path artwork fixture through the actual upload control.
  await page.locator('input[type="file"]').setInputFiles("docs/whiteaxe-fixtures/studio-generative.svg");
  await waitForPaths(144);
  await idle();
  assert.equal(await page.locator(".file-name").innerText(), "studio-generative.svg");
  assert.equal(await page.locator(".layer-row").count(), 4);
  const complex = await snapshot();
  assert.equal(new Set(complex.map(p => p.stroke)).size, 4);
  await page.locator(".advanced-settings > summary").click();
  await page.screenshot({ path: join(output, "09-generative-light.png"), fullPage: true });
  const firstLayerInk = await page.locator(".layer-row").first().locator(".layer-swatch").evaluate(el => getComputedStyle(el).backgroundColor);
  await page.locator(".layer-row").first().getByRole("checkbox").uncheck();
  await waitForPaths(108);
  await idle();
  assert.deepEqual(await snapshot(), complex.filter(p => p.stroke !== firstLayerInk));
  await page.getByRole("button", { name: "All", exact: true }).click();
  await waitForPaths(144);
  await idle();
  assert.deepEqual(await snapshot(), complex);
  await page.getByRole("button", { name: "Toggle theme" }).click();
  await page.screenshot({ path: join(output, "10-generative-dark.png"), fullPage: true });
  pass("complex four-ink artwork imports, filters and restores without geometry changes");
  // Guided workflow, using the real planner but never the serial port.
  await page.locator(".ink-settings > summary").click();
  await page.getByLabel("Selection mode").selectOption("stroke");
  assert.equal(await page.getByRole("button", { name: "Plot", exact: true }).count(), 0);
  await idle();
  const allInks = await snapshot();
  const initialOrder = await page.locator(".ink-queue .ink-name").allTextContents();
  assert.equal(initialOrder.length, 4);
  await page.locator(".ink-queue .ink-row").first().getByRole("button", { name: /down$/ }).click();
  const reordered = await page.locator(".ink-queue .ink-name").allTextContents();
  assert.equal(reordered[0], initialOrder[1]);
  assert.equal(await page.getByRole("button", { name: "Start multicolor plot" }).isDisabled(), true);
  await page.getByRole("button", { name: "Dry run", exact: true }).click();
  await waitForPaths(36);
  await idle();
  assert.equal(await page.locator(".ink-current .ink-name").innerText(), reordered[0]);
  assert.equal(await page.getByRole("button", { name: "Open SVG" }).isDisabled(), true);
  assert.equal(await page.locator(".placement-controls select").isDisabled(), true);
  assert.equal(await page.getByRole("button", { name: "Plot", exact: true }).count(), 0);
  await page.screenshot({ path: join(output, "11-ink-dry-run.png"), fullPage: true });
  for (let index = 0; index < reordered.length; index++) {
    const ink = await page.locator(".ink-current .layer-swatch").evaluate(el => getComputedStyle(el).backgroundColor);
    assert.deepEqual(await snapshot(), allInks.filter(p => p.stroke === ink));
    await page.getByRole("button", { name: "Simulate layer", exact: true }).click();
    await page.getByRole("button", { name: index === reordered.length - 1 ? "Finish sequence" : "Confirm & prepare next ink", exact: true }).click();
    await idle();
  }
  await page.getByRole("button", { name: "Close sequence", exact: true }).click();
  await waitForPaths(144);
  await idle();
  assert.deepEqual(await snapshot(), allInks);
  pass("four-ink dry run reorders, locks placement, confirms each layer and restores original selection");
  await page.locator(".ink-settings > summary").click();
  await page.getByRole("button", { name: "Plot", exact: true }).waitFor();
  await page.locator('input[type="file"]').setInputFiles("docs/whiteaxe-fixtures/colors-groups.svg");
  await idle();
  const pathGeometry = await snapshot();
  await page.getByLabel("Selection mode").selectOption("path");
  await idle();
  const paper = page.locator(".preview > svg.select-paper");
  const pointOnPath = (index) => paper.locator(`path[data-source-index="${index}"]`).first().evaluate(path => {
    const p = path.getPointAtLength(path.getTotalLength() / 2).matrixTransform(path.getScreenCTM());
    return { x: p.x, y: p.y };
  });
  const a = await pointOnPath(0);
  const b = await pointOnPath(4);
  await page.mouse.click(a.x, a.y);
  await idle();
  assert.equal(await page.locator(".custom-paths .layer-heading").innerText(), "1 paths selected");
  await page.keyboard.down("Shift");
  await page.mouse.click(b.x, b.y);
  await page.keyboard.up("Shift");
  await idle();
  assert.equal(await page.locator(".custom-paths .layer-heading").innerText(), "2 paths selected");
  const selectedSources = () => paper.locator("path[data-source-index]").evaluateAll(paths =>
    paths.filter(p => getComputedStyle(p).opacity === "1").map(p => Number(p.dataset.sourceIndex)));
  assert.deepEqual(await selectedSources(), [0, 4]);
  const rectangle = await paper.evaluate(svg => {
    const boxes = [0, 1].map(i => svg.querySelector(`path[data-source-index="${i}"]`).getBBox());
    const minX = Math.min(...boxes.map(b => b.x)) - 2;
    const minY = Math.min(...boxes.map(b => b.y)) - 2;
    const maxX = Math.max(...boxes.map(b => b.x + b.width)) + 2;
    const maxY = Math.max(...boxes.map(b => b.y + b.height)) + 2;
    const matrix = svg.getScreenCTM();
    const p = new DOMPoint(minX, minY).matrixTransform(matrix);
    const q = new DOMPoint(maxX, maxY).matrixTransform(matrix);
    return { x: p.x, y: p.y, endX: q.x, endY: q.y };
  });
  await page.mouse.move(rectangle.x, rectangle.y);
  await page.mouse.down();
  await page.mouse.move(rectangle.endX, rectangle.endY, { steps: 8 });
  await page.mouse.up();
  await idle();
  assert.deepEqual(await selectedSources(), [0, 1]);
  await page.getByRole("button", { name: "None", exact: true }).click();
  pass("canvas click, Shift-click and whole-path marquee use stable source identities");
  await page.getByLabel("Selection scope").selectOption("group:warm");
  await idle();
  await page.mouse.click(a.x, a.y);
  await idle();
  await page.mouse.click(b.x, b.y);
  await idle();
  assert.deepEqual(await selectedSources(), [0], "locked path click must not alter selection");
  await page.getByRole("button", { name: "All", exact: true }).click();
  await idle();
  assert.deepEqual(await selectedSources(), [0, 1], "All respects scope");
  const redScope = await page.getByLabel("Selection scope").locator("optgroup[label='By color'] option").evaluateAll(options => options.find(option => { const canvas = document.createElement("canvas"); const ctx = canvas.getContext("2d"); ctx.fillStyle = option.textContent; return ctx.fillStyle === "#c43e32"; })?.value);
  assert.ok(redScope, "red stroke scope missing");
  await page.getByLabel("Selection scope").selectOption(redScope);
  await idle();
  assert.deepEqual(await selectedSources(), [0], "switching scope removes paths of other colors");
  await page.mouse.move(rectangle.x, rectangle.y);
  await page.mouse.down();
  await page.mouse.move(rectangle.endX, rectangle.endY, { steps: 8 });
  await page.mouse.up();
  await idle();
  assert.deepEqual(await selectedSources(), [0], "rectangle excludes other colors");
  await page.getByRole("button", { name: "All", exact: true }).click();
  await idle();
  assert.deepEqual(await selectedSources(), [0, 4], "color scope spans SVG groups");
  await page.getByLabel("Selection scope").selectOption("all");
  await page.getByRole("button", { name: "None", exact: true }).click();
  pass("group and color scope restrict clicks, marquee and All; changing scope cannot retain locked paths");

  await page.locator(".path-tree summary").filter({ hasText: /^warm/ }).click();
  await page.getByLabel("Select group warm").check();
  await page.getByLabel("Pen name (e.g. Black 0.45 mm)").fill("Broad pen");
  await page.getByRole("button", { name: "Assign to pen", exact: true }).click();
  await page.getByRole("button", { name: "None", exact: true }).click();
  await page.locator(".path-tree").getByRole("checkbox", { name: /Path 1 · Broad pen/ }).check();
  await page.getByLabel("Pen name (e.g. Black 0.45 mm)").fill("Fine pen");
  await page.getByRole("button", { name: "Assign to pen", exact: true }).click();
  assert.match(await page.locator(".pen-assignments").innerText(), /2 assigned · 3 unassigned/);
  await page.locator(".ink-settings > summary").click();
  await idle();
  await page.getByRole("button", { name: "Dry run", exact: true }).click();
  await waitForPaths(1);
  await idle();
  assert.deepEqual(await snapshot(), [pathGeometry[1]]);
  await page.getByRole("button", { name: "Simulate layer", exact: true }).click();
  await page.getByRole("button", { name: "Confirm & prepare next ink" }).click();
  await idle();
  assert.deepEqual(await snapshot(), [pathGeometry[0]]);
  await page.getByRole("button", { name: "Simulate layer", exact: true }).click();
  await page.getByRole("button", { name: "Finish sequence" }).click();
  await page.getByRole("button", { name: "Close sequence" }).click();
  await waitForPaths(5);
  await page.locator(".ink-settings > summary").click();
  await page.getByLabel("Selection mode").selectOption("stroke");
  await idle();
  pass("custom group and individual path pen assignment, exclusive ownership, exact guided geometry");
  const previous = await snapshot();
  await page.locator('input[type="file"]').setInputFiles({ name: "invalid.svg", mimeType: "image/svg+xml", buffer: Buffer.from("<svg><broken>") });
  await page.getByRole("alert").filter({ hasText: "Invalid SVG document" }).waitFor();
  assert.deepEqual(await snapshot(), previous);
  assert.equal(await page.getByRole("button", { name: "Plot", exact: true }).isDisabled(), true);
  await page.locator('input[type="file"]').setInputFiles("docs/calibration/01-square-20mm.svg");
  await idle();
  await page.locator(".placement-error").waitFor({ state: "hidden" });
  await page.locator(".placement-controls select").selectOption("manual");
  await page.getByLabel("Scale (%)", { exact: true }).fill("100");
  await page.getByLabel("X (mm)", { exact: true }).fill("20");
  await page.getByLabel("Y (mm)", { exact: true }).fill("20");
  await idle();
  await page.locator(".placement-error").waitFor({ state: "hidden" });
  const calibration = points(await snapshot());
  const calX = calibration.filter((_, i) => i % 2 === 0);
  const calY = calibration.filter((_, i) => i % 2 === 1);
  near(Math.min(...calX), 20, 0.01);
  near(Math.max(...calX), 40, 0.01);
  near(Math.min(...calY), 20, 0.01);
  near(Math.max(...calY), 40, 0.01);
  pass("invalid SVG preserves previous artwork and blocks plot; calibration file imports at physical size");
  await page.getByRole("button", { name: "90°", exact: true }).click();
  await idle();
  assert.equal(await page.getByRole("button", { name: "90°", exact: true }).getAttribute("aria-pressed"), "true");
  await page.getByRole("button", { name: "0°", exact: true }).click();
  await idle();
  pass("rotation buttons set and restore artwork rotation");
  await page.screenshot({ path: join(output, "12-calibration.png"), fullPage: true });
  assert.deepEqual(errors, [], "uncaught browser errors");
  pass("no uncaught browser errors");
  }
} catch (error) {
  if (page) await page.screenshot({ path: join(output, "failure.png"), fullPage: true }).catch(() => {});
  throw error;
} finally {
  console.log(JSON.stringify({ checks, errors }));
  await browser?.close();
  await new Promise((done) => server.close(done));
}
