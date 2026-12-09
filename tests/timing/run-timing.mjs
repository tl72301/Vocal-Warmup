// Timing check: response start measured on 20 recordings with known
// timing, played into headless Chrome as a fake microphone.
//
//   npm run build && npm run test:timing            (both modes)
//   MODES=direct npm run test:timing                 (one mode)
//   BASE_URL=http://localhost:3000 npm run test:timing  (use a running server)
//
// Writes tests/timing/results/<mode>.json and test-results/screenshots/timing-<mode>.png.
// Exits non-zero unless every case is within 150 ms.

import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(import.meta.url)("playwright"); // preinstalled in the sandbox

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const fixtures = join(here, "fixtures");
const manifestPath = join(fixtures, "manifest.json");
const micPath = join(fixtures, "build", "mic.wav");
const resultsDir = join(here, "results");
const shotsDir = join(root, "test-results", "screenshots");
const modes = (process.env.MODES ?? "direct,webrtc").split(",").map((s) => s.trim()).filter(Boolean);

if (!existsSync(manifestPath) || !existsSync(micPath)) {
  console.log("fixtures missing; building them");
  await run("node", [join(here, "build-fixtures.mjs")], { NODE_USE_ENV_PROXY: "1" });
}
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));

let server = null;
let base = process.env.BASE_URL;
if (!base) {
  const port = 3100 + Math.floor(Math.random() * 200);
  base = `http://localhost:${port}`;
  server = spawn("npx", ["next", "start", "-p", String(port)], { cwd: root, stdio: "ignore", env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1", VOCAL_WARMUP_LAB: "1" } });
  await waitFor(base);
}

mkdirSync(resultsDir, { recursive: true });
mkdirSync(shotsDir, { recursive: true });
let allPass = true;
try {
  for (const mode of modes) {
    const r = await runMode(mode);
    const passed = r.cases.filter((c) => c.pass).length;
    allPass &&= passed === r.cases.length;
    writeFileSync(join(resultsDir, `${mode}.json`), JSON.stringify({ ...r, events: undefined, trace: undefined }, null, 2));
    // Raw analyzer trace for offline replay (tests/unit/replay.test.ts).
    writeFileSync(join(resultsDir, `${mode}.trace.json`), JSON.stringify({ mode, cases: r.cases.map(({ id, trueOnset, trueAiEnd, trueResponse, noise }) => ({ id, trueOnset, trueAiEnd, trueResponse, noise })), ...r.trace }));
    printTable(r);
  }
} finally {
  server?.kill();
}
process.exit(allPass ? 0 : 1);

async function runMode(mode) {
  const browser = await chromium.launch({
    args: [
      "--use-fake-ui-for-media-stream",
      "--use-fake-device-for-media-stream",
      `--use-file-for-fake-audio-capture=${micPath}%noloop`,
      "--autoplay-policy=no-user-gesture-required",
    ],
  });
  try {
    const context = await browser.newContext({ viewport: { width: 820, height: 1180 }, deviceScaleFactor: 2 });
    await context.grantPermissions(["microphone"], { origin: base });
    const page = await context.newPage();
    page.on("pageerror", (e) => console.error("[page]", e.message));
    await page.route("**/__fixtures/**", (route) => {
      const rel = decodeURIComponent(new URL(route.request().url()).pathname.replace(/^\/__fixtures\//, ""));
      const file = join(fixtures, rel);
      if (!file.startsWith(fixtures) || !existsSync(file)) return route.fulfill({ status: 404 });
      route.fulfill({ status: 200, body: readFileSync(file), contentType: rel.endsWith(".json") ? "application/json" : "audio/wav" });
    });
    await page.goto(`${base}/lab/timing`, { waitUntil: "networkidle" });
    await page.waitForFunction(() => !!window.__harness);
    const started = Date.now();
    const ticker = setInterval(async () => {
      const p = await page.evaluate(() => window.__harnessProgress).catch(() => null);
      if (p) process.stdout.write(`\r[${mode}] ${p.phase} ${p.done}/${p.total}  ${Math.round((Date.now() - started) / 1000)}s   `);
    }, 2000);
    const pending = page.evaluate((m) => window.__harness.run(m), mode);
    // A mid-run picture of the live scope, once a few answers have been measured.
    setTimeout(() => page.screenshot({ path: join(shotsDir, `timing-scope-${mode}.png`), clip: { x: 0, y: 0, width: 820, height: 640 } }).catch(() => {}), 62000);
    const result = await pending;
    clearInterval(ticker);
    process.stdout.write("\n");
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(shotsDir, `timing-${mode}.png`), fullPage: true });
    return result;
  } finally {
    await browser.close();
  }
}

function printTable(r) {
  const errs = r.cases.map((c) => c.responseErrorMs).filter((x) => x !== null).map(Math.abs).sort((a, b) => a - b);
  const passed = r.cases.filter((c) => c.pass).length;
  console.log(`\n${r.mode}: ${passed}/${r.cases.length} within 150 ms · median |error| ${errs[Math.floor(errs.length / 2)] ?? "-"} ms · worst ${errs[errs.length - 1] ?? "-"} ms · loopback ${r.loopbackDelayMs ?? "-"} ms`);
  console.log(" id  audio            true_s  meas_s  err_ms  aiEnd_ms  onset_ms  note");
  for (const c of r.cases) {
    console.log(
      `${String(c.id).padStart(3)}  ${c.noise.padEnd(15)} ${c.trueResponse.toFixed(3).padStart(7)} ${(c.detectedResponse?.toFixed(3) ?? "—").padStart(7)} ${String(c.responseErrorMs ?? "—").padStart(7)} ${String(c.aiEndErrorMs ?? "—").padStart(9)} ${String(c.onsetErrorMs ?? "—").padStart(9)}  ${c.note ?? ""}`,
    );
  }
  if (r.extraMeasurements?.length) console.log(`  (${r.extraMeasurements.length} other measurements: ${r.extraMeasurements.map((m) => m.kind).join(", ")})`);
}

function run(cmd, args, env) {
  return new Promise((res, rej) => {
    const p = spawn(cmd, args, { stdio: "inherit", env: { ...process.env, ...env } });
    p.on("exit", (code) => (code === 0 ? res() : rej(new Error(`${cmd} exited ${code}`))));
  });
}

async function waitFor(url) {
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`server at ${url} did not start`);
}
