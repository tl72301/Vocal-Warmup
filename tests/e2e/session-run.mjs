// Full warm-ups in real time in headless Chrome, with the test voice
// (?voice=mock) and recorded speech as the microphone. Checks each session ends
// within 10 s of its plan and before the event, and takes screenshots.
//
//   npm run build && node tests/e2e/session-run.mjs
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(import.meta.url)("playwright");
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const mic = join(root, "tests/timing/fixtures/build/conversation-mic.wav");
const shots = join(root, "test-results/screenshots");
mkdirSync(shots, { recursive: true });
if (!existsSync(mic)) throw new Error("run: node tests/e2e/build-conversation-mic.mjs");

let base = process.env.BASE_URL;
let server = null;
if (!base) {
  const port = 3300 + Math.floor(Math.random() * 300);
  base = `http://localhost:${port}`;
  server = spawn("npx", ["next", "start", "-p", String(port)], { cwd: root, stdio: "ignore", env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1" } });
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(base)).ok) break; } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
}

const RUNS = [
  { name: "quick", mode: "Something else", length: "5", eventInMin: 9, actions: [], shots: [[25, "4-session"], [70, "5-sprint"], [118, "6-question"], [200, "7-game"]] },
  { name: "interview-shrunk", mode: "Interview", length: "10", eventInMin: 9, actions: [{ at: 40, do: "pause", for: 20 }, { at: 150, do: "skip" }] },
  { name: "lockin-only", mode: "Exam", length: "10", eventInMin: 5.5, actions: [] },
];

const browser = await chromium.launch({
  args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${mic}`, "--autoplay-policy=no-user-gesture-required"],
});

async function runOne(run) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  await context.grantPermissions(["microphone"], { origin: base });
  const page = await context.newPage();
  page.on("pageerror", (e) => console.error(`[${run.name}]`, e.message));
  const shot = (n) => page.screenshot({ path: join(shots, `session-${run.name}-${n}.png`) });
  await page.goto(`${base}/?voice=mock`, { waitUntil: "load" });
  // An exact start time comes in the way a calendar reminder's link brings it (?at=HH:MM).
  const hhmm = await page.evaluate((m) => {
    const d = new Date(Date.now() + m * 60000);
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  }, run.eventInMin);
  await page.goto(`${base}/?voice=mock&at=${hhmm}`, { waitUntil: "load" });
  await page.waitForTimeout(800);
  await page.getByRole("radio", { name: new RegExp(run.mode) }).click();
  if (run.length) await page.getByRole("radio", { name: `${run.length} minutes`, exact: true }).click();
  await page.waitForTimeout(300);
  await shot("1-setup");
  await page.getByRole("button", { name: "Start my warm-up" }).click();
  await page.getByRole("button", { name: "I'm ready" }).waitFor({ timeout: 30000 });
  await page.waitForTimeout(600);
  await shot("2-micheck");
  await page.getByRole("button", { name: "I'm ready" }).click();
  await page.waitForTimeout(1200);
  await shot("3-countdown");
  const t0 = Date.now();
  await page.waitForSelector('[aria-label="Rounds"]', { timeout: 10000 });
  const pending = [...run.actions];
  let shotSession = false;
  for (;;) {
    const done = await page.evaluate(() => !!window.__vocalWarmupResults);
    if (done) break;
    const el = (Date.now() - t0) / 1000;
    if (run.shots) {
      while (run.shots.length && el >= run.shots[0][0]) await shot(run.shots.shift()[1]);
    } else if (!shotSession && el > 25) { await shot("4-session"); shotSession = true; }
    const a = pending[0];
    if (a && el >= a.at) {
      pending.shift();
      if (a.do === "pause") {
        await page.getByRole("button", { name: "Pause" }).click();
        await page.waitForTimeout(800);
        await shot("5-paused");
        await page.waitForTimeout(a.for * 1000 - 800);
        await page.getByRole("button", { name: "Resume" }).click();
      } else if (a.do === "skip") {
        await page.getByRole("button", { name: "Skip round" }).click();
      }
    }
    if (el > 15 * 60) throw new Error(`${run.name}: did not finish`);
    await page.waitForTimeout(500);
  }
  const r = await page.evaluate(() => window.__vocalWarmupResults);
  await page.waitForTimeout(800);
  await shot("8-scorecard");
  await page.screenshot({ path: join(shots, `session-${run.name}-scorecard-full.png`), fullPage: true });
  await context.close();
  return { run: run.name, scorecard: r.scorecard, sprints: r.sprints, planKind: r.planKind, plannedSec: r.plannedSec, ranSec: +r.ranSec.toFixed(2), offsetSec: +r.offsetSec.toFixed(2), beforeEventSec: r.beforeEventSec === null ? null : +r.beforeEventSec.toFixed(1), reason: r.reason, roundsRun: r.roundsRun, responseStarts: r.responseStarts.length };
}

let ok = true;
try {
  const results = await Promise.all(RUNS.map(runOne));
  for (const r of results) {
    // Lock in's last exchange done: the closing line came early (never late). So does a Skip that lands
    // in Lock in, which a short plan makes of the scripted one (the plan's length depends on the clock).
    const early = r.reason === "lockin_done" || r.reason === "wrapped_up";
    const pass = (early ? r.offsetSec <= 10 : Math.abs(r.offsetSec) <= 10) && (r.beforeEventSec === null || r.beforeEventSec >= 170);
    ok &&= pass;
    console.log(`  scorecard: warm-up ${r.scorecard?.warmup} gain ${r.scorecard?.gain} sub ${JSON.stringify(r.scorecard?.sub)} sprints ${JSON.stringify(r.sprints)}`);
    console.log(`${pass ? "PASS" : "FAIL"} ${r.run}: ${r.planKind} ${r.plannedSec}s planned, ran ${r.ranSec}s (${r.offsetSec >= 0 ? "+" : ""}${r.offsetSec}s), ${r.beforeEventSec}s before event, ${r.reason}, rounds ${r.roundsRun.join(">")}, ${r.responseStarts} answers measured`);
  }
  writeFileSync(join(root, process.env.RESULTS_FILE ?? "test-results/browser-sessions.json"), JSON.stringify(results, null, 2));
} finally {
  await browser.close();
  server?.kill();
}
process.exit(ok ? 0 : 1);
