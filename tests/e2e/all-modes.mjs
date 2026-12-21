// A full warm-up runs start to finish in every mode and at every
// length (Interview, Exam, Presentation at 5, 10 and 15 minutes; Quick at 5),
// in real time in headless Chrome, with the test voice (?voice=mock), recorded
// speech as the mic, and real question banks from /api/plan for the runs with
// material. Plus one run with a seeded baseline that takes the early-end offer.
//
//   npm run build
//   OPENAI_API_KEY=sk-dummy NODE_USE_ENV_PROXY=1 ONLY=interview-5,quick-5 node tests/e2e/all-modes.mjs
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(import.meta.url)("playwright");
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const mic = join(root, "tests/timing/fixtures/build/conversation-mic.wav");
const shots = join(root, "test-results/screenshots");
// PREFIX names this run's results folder and screenshots, so a later run doesn't overwrite them.
const prefix = process.env.PREFIX ?? "all-modes";
const outDir = join(root, "test-results", prefix);
mkdirSync(shots, { recursive: true });
mkdirSync(outDir, { recursive: true });
if (!existsSync(mic)) throw new Error("run: node tests/e2e/build-conversation-mic.mjs");

const MATERIAL = {
  Interview: readFileSync(join(root, "tests/plan/sample-jd.txt"), "utf8"),
  Exam: readFileSync(join(root, "tests/e2e/material/exam-notes.txt"), "utf8"),
  Presentation: readFileSync(join(root, "tests/e2e/material/talk-outline.txt"), "utf8"),
  Quick: "",
};
const POINTS = {
  Interview: ["I design for patients who find apps hard", "I use research and data together", "I help designers grow"],
  Exam: ["Respiration makes ATP in mitochondria", "Photosynthesis has two stages", "Natural selection needs variation"],
  Presentation: ["Status meetings repeat the dashboards", "The pilot cut meeting hours by 40%", "Approve a one-quarter rollout"],
  Quick: [],
};

const ALL = [
  ...["Interview", "Exam", "Presentation"].flatMap((mode) => [5, 10, 15].map((len) => ({ name: `${mode.toLowerCase()}-${len}`, mode, length: len }))),
  { name: "quick-5", mode: "Quick", length: 5 },
  { name: "wrapup", mode: "Interview", length: 10, seedBaseline: [3.0, 3.5, 4.0], wrapUp: true },
];
const only = (process.env.ONLY ?? "").split(",").filter(Boolean);
const RUNS = only.length ? ALL.filter((r) => only.includes(r.name)) : ALL;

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

const browser = await chromium.launch({
  args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${mic}`, "--autoplay-policy=no-user-gesture-required"],
});

async function runOne(run) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  await context.grantPermissions(["microphone"], { origin: base });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const shot = (n, full = false) => page.screenshot({ path: join(shots, `${prefix}-${run.name}-${n}.png`), fullPage: full });
  await page.goto(`${base}/?voice=mock`, { waitUntil: "load" });
  await page.waitForTimeout(800);
  if (run.seedBaseline) {
    await page.waitForFunction(() => !!window.__vocalWarmupTest, null, { timeout: 10000 });
    await page.evaluate(async (medians) => {
      let t = Date.now() - 86400000;
      for (const m of medians) {
        t += 60000;
        await window.__vocalWarmupTest.saveSession({
          // v: the scoring these count under (SCORE_VERSION in lib/scoring/score.ts); only current ones make a baseline.
          id: `seed-${t}`, v: 3, mode: "interview", lengthMin: 10, startedAt: t, endedAt: t + 600000, plannedSec: 600, ranSec: 600, reason: "time",
          scorecard: { warmup: 60, gain: 2, medianResponseSec: m, answersScored: 8, sub: { speed: 50, flow: 60, recall: 60, opener: 70 }, weights: { speed: 0.35, flow: 0.25, recall: 0.15, opener: 0.25 } },
          thresholds: { tFast: 0.5, tSlow: 3, paceLow: 120, paceHigh: 170, paceFalloff: 40, longPauseSec: 2, pausesPerMinZero: 4, recallPer30s: 8 },
          sprints: [], log: [],
        });
      }
    }, run.seedBaseline);
  }
  // "Quick" is the general mode, shown as "Something else".
  await page.getByRole("radio", { name: run.mode === "Quick" ? "Something else" : new RegExp(run.mode) }).click();
  await page.getByRole("radio", { name: `${run.length} minutes`, exact: true }).click();
  const material = MATERIAL[run.mode];
  await page.getByLabel(/What should the questions be about/).fill(material);
  const pts = POINTS[run.mode];
  for (let i = 0; i < 3; i++) await page.getByLabel(`Key point ${i + 1}`).fill(pts[i] ?? "");
  let suggested = null;
  if (run.mode === "Exam") {
    // Exam runs take the three key points suggested from the material.
    for (let i = 0; i < 3; i++) await page.getByLabel(`Key point ${i + 1}`).fill("");
    // Suggestions appear by themselves once the material settles; take all three.
    await page.getByRole("button", { name: "Add all" }).click({ timeout: 60000 });
    await page.waitForFunction(() => [1, 2, 3].every((i) => document.querySelector(`[aria-label="Key point ${i}"]`)?.value.trim()), null, { timeout: 60000 });
    suggested = await page.evaluate(() => [1, 2, 3].map((i) => document.querySelector(`[aria-label="Key point ${i}"]`).value.length));
  }
  if (run.mode === "Presentation") await page.getByRole("radio", { name: "1 minute", exact: true }).click();
  await page.waitForTimeout(300);
  await shot("1-setup", true);
  await page.getByRole("button", { name: "Start my warm-up" }).click();
  await page.getByRole("button", { name: "I'm ready" }).waitFor({ timeout: 30000 });
  await page.waitForTimeout(600);
  await page.getByRole("button", { name: "I'm ready" }).click();
  await page.waitForSelector('[aria-label="Rounds"]', { timeout: 15000 });
  const t0 = Date.now();
  let gameShot = false;
  let gameSeenAt = null;
  let wrapped = false;
  for (;;) {
    if (await page.evaluate(() => !!window.__vocalWarmupResults)) break;
    const round = await page.locator('[aria-label="Rounds"] [aria-current="step"]').textContent().catch(() => "");
    if (round?.includes("Game speed")) {
      gameSeenAt ??= Date.now();
      if (!gameShot && Date.now() - gameSeenAt > 25000) {
        await shot("2-game");
        gameShot = true;
      }
      if (run.wrapUp && !wrapped && (await page.getByRole("button", { name: "Wrap up now" }).isVisible().catch(() => false))) {
        await shot("3-offer");
        await page.getByRole("button", { name: "Wrap up now" }).click();
        wrapped = true;
      }
    }
    if ((Date.now() - t0) / 1000 > 17 * 60) throw new Error(`${run.name}: did not finish`);
    await page.waitForTimeout(500);
  }
  const r = await page.evaluate(() => window.__vocalWarmupResults);
  await page.waitForTimeout(13000); // the key-point check
  await shot("4-scorecard", true);
  await context.close();
  return {
    run: run.name, mode: run.mode, length: run.length, planKind: r.planKind, plannedSec: r.plannedSec, ranSec: +r.ranSec.toFixed(2), offsetSec: +r.offsetSec.toFixed(2),
    reason: r.reason, roundsRun: r.roundsRun, answers: r.responseStarts.length, scorecard: { warmup: r.scorecard.warmup, gain: r.scorecard.gain, sub: r.scorecard.sub },
    sprints: r.sprints, bankSource: r.bankSource, keyPoints: r.keyPoints, suggestedKeyPointLengths: suggested, game: r.gameSummary, pageErrors: errors, wrapped,
  };
}

function check(run, r) {
  const fails = [];
  if (run.wrapUp) {
    if (r.reason !== "wrapped_up") fails.push(`expected wrapped_up, got ${r.reason}`);
  } else {
    // Lock in's last exchange done: the closing line came early (never late).
    const early = r.reason === "lockin_done";
    if (early ? r.offsetSec > 10 : Math.abs(r.offsetSec) > 10) fails.push(`ended ${r.offsetSec}s off plan`);
    if (r.reason !== "time" && !early) fails.push(`reason ${r.reason}`);
  }
  for (const id of ["loosen", "speed", "game", "lockin"]) if (!r.roundsRun.includes(id)) fails.push(`no ${id} round`);
  if (!r.game || r.game.asks < 1 || r.game.queued < 1) fails.push("game speed did not run");
  if (MATERIAL[run.mode] && r.bankSource !== "material") fails.push(`bank ${r.bankSource}`);
  if (!MATERIAL[run.mode] && r.bankSource !== "builtin") fails.push(`bank ${r.bankSource}`);
  if (r.keyPoints !== (run.mode === "Exam" ? 3 : POINTS[run.mode].length)) fails.push("key points missing");
  if (r.game && r.game.voiceConnections < 2) fails.push(`voice connected ${r.game.voiceConnections}x (expected a reconnect after Speed)`);
  if (r.pageErrors.length) fails.push(`page errors: ${r.pageErrors.join(" | ").slice(0, 200)}`);
  // The recorded speaker answers in a few seconds every time, also when asked for a long opening:
  // those are answers, and a session full of them has a score.
  if (r.answers >= 10 && r.scorecard?.warmup == null) fails.push(`${r.answers} answers measured but no Warm-up score`);
  return fails;
}

// The recorded speaker talks on its own schedule and in short stretches: it rarely gives an opening of
// 8 s or more as its first or second reply, so a run without one is noted, not failed. (Openings are
// exercised by the robot speaker, tests/robot/run.mjs.)
const hasOpening = (run) => ["Interview", "Presentation"].includes(run.mode);

let ok = true;
try {
  const results = await Promise.all(RUNS.map((run) => runOne(run).then((r) => ({ run, r })).catch((e) => ({ run, err: String(e) }))));
  for (const { run, r, err } of results) {
    if (err) {
      ok = false;
      console.log(`FAIL ${run.name}: ${err}`);
      continue;
    }
    const fails = check(run, r);
    const notes = hasOpening(run) && r.game?.opener == null ? ["no opening of 8 s or more from the recorded speaker"] : [];
    r.notes = notes;
    r.pass = fails.length === 0;
    r.fails = fails;
    ok &&= r.pass;
    writeFileSync(join(outDir, `${run.name}.json`), JSON.stringify(r, null, 2));
    console.log(`${r.pass ? "PASS" : "FAIL"} ${run.name}: ${r.plannedSec}s planned, ran ${r.ranSec}s (${r.offsetSec >= 0 ? "+" : ""}${r.offsetSec}s), ${r.reason}, rounds ${r.roundsRun.join(">")}, ${r.answers} answers, bank ${r.bankSource}, game ${JSON.stringify(r.game)}${fails.length ? ` — ${fails.join("; ")}` : ""}${notes.length ? ` (${notes.join("; ")})` : ""}`);
  }
} finally {
  await browser.close();
  server?.kill();
}
process.exit(ok ? 0 : 1);
