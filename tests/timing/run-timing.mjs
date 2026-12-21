// Timing check: response start measured on 20 recordings with known
// timing, played into headless Chrome as a fake microphone.
//
//   npm run build && npm run test:timing            (both modes)
//   MODES=direct npm run test:timing                 (one mode)
//   BASE_URL=http://localhost:3000 npm run test:timing  (use a running server)
//
//   FREEZE_MS=30 MODES=direct npm run test:timing     (freeze the browser 30 ms in every 100, as a
//                                                      CPU quota does: shows what a starved machine reports)
//   SILENT_LOOPBACK=1 MODES=webrtc npm run test:timing  (send silence through the loopback: shows
//                                                      what a dead partner channel reports)
//
// Writes tests/timing/results/<mode>.json and test-results/screenshots/timing-<mode>.png.
//
// Exit codes: 0 every case within 150 ms; 1 a case outside it (or measured differently by a replay
// of the run's own recording), on a rig that held; 2 setup failure.
// A setup failure means the rig didn't hold (the recording and the audio clock drifted apart, the
// partner's channel was silent, a marker went missing: lib/lab/rig.ts), so the "true" times were
// wrong and the run says nothing about the 150 ms target. Its numbers go to test-results/timing/
// and the reference results stay as they were.

import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { execSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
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
const setupDir = join(root, "test-results", "timing");
const modes = (process.env.MODES ?? "direct,webrtc").split(",").map((s) => s.trim()).filter(Boolean);
const freezeMs = Number(process.env.FREEZE_MS ?? 0);

// The recording is built locally from the committed clips; one left over from an older layout
// (a different length than the manifest says) would look like lost audio.
const micMatches = () => {
  if (!existsSync(manifestPath) || !existsSync(micPath)) return false;
  const m = JSON.parse(readFileSync(manifestPath, "utf8"));
  return statSync(micPath).size === 44 + m.durationSamples * 2;
};
if (!micMatches()) {
  console.log("fixtures missing or out of date; building them");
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
let setupFailed = false;
try {
  for (const mode of modes) {
    const r = await runMode(mode);
    const passed = r.cases.filter((c) => c.pass).length;
    if (!r.rig.ok) {
      // The rig didn't hold: keep the numbers for diagnosis, away from the reference results.
      setupFailed = true;
      mkdirSync(setupDir, { recursive: true });
      writeFileSync(join(setupDir, `${mode}.setup-failure.json`), JSON.stringify({ ...r, events: undefined, trace: undefined }, null, 2));
      printTable(r);
      continue;
    }
    allPass &&= passed === r.cases.length && !r.replayDiffers?.length;
    writeFileSync(join(resultsDir, `${mode}.json`), JSON.stringify({ ...r, events: undefined, trace: undefined }, null, 2));
    // Raw analyzer trace for offline replay (tests/unit/replay.test.ts).
    writeFileSync(join(resultsDir, `${mode}.trace.json`), JSON.stringify({ mode, cases: r.cases.map(({ id, trueOnset, trueAiEnd, trueResponse, noise }) => ({ id, trueOnset, trueAiEnd, trueResponse, noise })), ...r.trace }));
    printTable(r);
  }
} finally {
  server?.kill();
}
process.exit(setupFailed ? 2 : allPass ? 0 : 1);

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
    const thaw = freezeMs > 0 ? freezeBrowser(freezeMs) : () => {};
    const pending = page.evaluate(([m, o]) => window.__harness.run(m, o), [mode, { silentLoopback: process.env.SILENT_LOOPBACK === "1" }]).finally(thaw);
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

/**
 * Freezes this run's own browser (the one started with the recording as its microphone, and its
 * child processes) for `ms` in every 100 ms: what a CPU quota does to a container. Returns the
 * function that stops it and lets everything run again.
 */
function freezeBrowser(ms) {
  const list = (cmd) => { try { return execSync(`${cmd} || true`).toString().split("\n").filter(Boolean).map(Number); } catch { return []; } };
  const tree = () => {
    const out = new Set(list("pgrep -f use-file-for-fake-audio-capture").filter((p) => p !== process.pid));
    for (let grew = true; grew; ) {
      grew = false;
      for (const p of [...out]) for (const c of list(`pgrep -P ${p}`)) if (!out.has(c)) grew = !!out.add(c);
    }
    return [...out];
  };
  const signal = (pids, sig) => { for (const p of pids) { try { process.kill(p, sig); } catch {} } };
  let pids = tree();
  let listed = Date.now();
  let stopped = false;
  const beat = setInterval(() => {
    if (stopped) return;
    signal(pids, "SIGSTOP");
    setTimeout(() => {
      signal(pids, "SIGCONT");
      // Look for new child processes only while everything runs: listing them takes a moment,
      // and the browser mustn't sit frozen for it.
      if (!stopped && Date.now() - listed > 2000) {
        pids = tree();
        listed = Date.now();
      }
    }, ms);
  }, 100);
  return () => {
    stopped = true;
    clearInterval(beat);
    signal(tree(), "SIGCONT");
  };
}

function printTable(r) {
  const errs = r.cases.map((c) => c.responseErrorMs).filter((x) => x !== null).map(Math.abs).sort((a, b) => a - b);
  const passed = r.cases.filter((c) => c.pass).length;
  const rig = r.rig;
  const clock = rig.clock ? ` · audio clock at ${(rig.clock.audioPerWall * 100).toFixed(2)}% of real time (${Math.round(rig.clock.lostMs)} ms behind, longest stall ${Math.round(rig.clock.worstStallMs)} ms)` : "";
  console.log(`\n${r.mode} rig: recording against the audio clock ${rig.micDriftMs === null ? "not measured" : `${Math.round(rig.micDriftMs)} ms`}${clock}`);
  if (!rig.ok) {
    console.log(`${r.mode}: SETUP FAILURE: the rig didn't hold, so this run is no verdict on the 150 ms target.`);
    for (const p of rig.problems) console.log(`  - ${p}`);
    if (!r.cases.length) return;
    console.log("  The numbers below are what came out, for diagnosis only.");
  }
  console.log(`\n${r.mode}: ${passed}/${r.cases.length} within 150 ms · median |error| ${errs[Math.floor(errs.length / 2)] ?? "-"} ms · worst ${errs[errs.length - 1] ?? "-"} ms · loopback ${r.loopbackDelayMs ?? "-"} ms`);
  console.log(" id  audio            true_s  meas_s  err_ms  aiEnd_ms  onset_ms  note");
  for (const c of r.cases) {
    console.log(
      `${String(c.id).padStart(3)}  ${c.noise.padEnd(15)} ${c.trueResponse.toFixed(3).padStart(7)} ${(c.detectedResponse?.toFixed(3) ?? "—").padStart(7)} ${String(c.responseErrorMs ?? "—").padStart(7)} ${String(c.aiEndErrorMs ?? "—").padStart(9)} ${String(c.onsetErrorMs ?? "—").padStart(9)}  ${c.note ?? ""}`,
    );
  }
  if (r.extraMeasurements?.length) console.log(`  (${r.extraMeasurements.length} other measurements: ${r.extraMeasurements.map((m) => m.kind).join(", ")})`);
  // The detectors are pure, so the run's own recording, replayed, must give the same numbers.
  if (r.replayDiffers?.length) {
    console.log(`  REPLAY DISAGREES on ${r.replayDiffers.map((d) => `case ${d.id} (browser ${d.liveMs ?? "nothing"} ms, replay ${d.replayMs ?? "nothing"} ms)`).join(", ")}: that result hung on something other than the audio.`);
  } else if (r.cases.length && r.replayDiffers) console.log("  A replay of this run's recording measures the same as the browser did, case by case.");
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
