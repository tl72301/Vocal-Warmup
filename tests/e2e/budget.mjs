// Budget mode, end to end, in real time: a Quick warm-up with the turn-based
// partner (transcribe → small model → text-to-speech), recorded speech as the
// mic, and real OpenAI calls. Needs no WebRTC, so it runs anywhere.
//
//   npm run build && OPENAI_API_KEY=sk-dummy NODE_USE_ENV_PROXY=1 node tests/e2e/budget.mjs
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(import.meta.url)("playwright");
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const mic = join(root, "tests/timing/fixtures/build/conversation-mic.wav");
if (!existsSync(mic)) throw new Error("run: node tests/e2e/build-conversation-mic.mjs");

const port = 3300 + Math.floor(Math.random() * 300);
const base = `http://localhost:${port}`;
const server = spawn("npx", ["next", "start", "-p", String(port)], { cwd: root, stdio: "ignore", env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1" } });
for (let i = 0; i < 100; i++) {
  try { if ((await fetch(base)).ok) break; } catch {}
  await new Promise((r) => setTimeout(r, 200));
}
const browser = await chromium.launch({
  args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${mic}`, "--autoplay-policy=no-user-gesture-required"],
});
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
await ctx.grantPermissions(["microphone"], { origin: base });
const page = await ctx.newPage();
const errors = [];
const calls = { transcribe: 0, turn: 0, speak: 0, failed: 0 };
page.on("pageerror", (e) => errors.push(e.message));
page.on("response", (r) => {
  const u = new URL(r.url()).pathname;
  for (const k of ["transcribe", "turn", "speak"]) if (u === `/api/${k}`) { calls[k]++; if (!r.ok()) calls.failed++; }
});
let ok = false;
try {
  await page.goto(`${base}/?voice=budget`, { waitUntil: "load" });
  await page.getByRole("radio", { name: "Something else" }).check({ force: true });
  await page.getByRole("radio", { name: "5 minutes", exact: true }).check({ force: true });
  await page.getByRole("button", { name: "Start my warm-up" }).click();
  await page.getByRole("button", { name: "I'm ready" }).waitFor({ timeout: 40000 });
  await page.waitForFunction(() => [...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "I'm ready" && !b.disabled), null, { timeout: 40000 });
  await page.getByRole("button", { name: "I'm ready" }).click();
  await page.waitForSelector('[aria-label="Rounds"]', { timeout: 15000 });
  const t0 = Date.now();
  let shot = false;
  for (;;) {
    if (await page.evaluate(() => !!window.__vocalWarmupResults)) break;
    if (!shot && Date.now() - t0 > 40000) { await page.screenshot({ path: join(root, "test-results/screenshots/budget-session.png") }); shot = true; }
    if (Date.now() - t0 > 7 * 60000) throw new Error("did not finish");
    await page.waitForTimeout(500);
  }
  const r = await page.evaluate(() => window.__vocalWarmupResults);
  const out = {
    plannedSec: r.plannedSec, ranSec: +r.ranSec.toFixed(2), offsetSec: +r.offsetSec.toFixed(2), reason: r.reason, roundsRun: r.roundsRun,
    answers: r.responseStarts.length, liveSec: r.liveSec, userTurnsHeard: r.gameSummary.userTurnsHeard, partnerTurns: r.gameSummary.partnerTurns,
    scorecard: { warmup: r.scorecard.warmup, gain: r.scorecard.gain, sub: r.scorecard.sub, paceWpm: r.scorecard.paceWpm }, calls, pageErrors: errors,
    openingSec: r.gameSummary.opener, gamePrompts: r.gameSummary.prompts.length,
  };
  // The numbers file, to run through the checker when a result needs explaining.
  mkdirSync(join(root, "test-results"), { recursive: true });
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download my numbers" }).first().click()]);
  await download.saveAs(join(root, "test-results/budget-numbers.json"));
  const fails = [];
  // Lock in's last exchange done: the closing line came early (never late).
  const early = out.reason === "lockin_done";
  if (early ? out.offsetSec > 10 : Math.abs(out.offsetSec) > 10) fails.push(`ended ${out.offsetSec}s off plan`);
  if (out.reason !== "time" && !early) fails.push(`reason ${out.reason}`);
  if (out.userTurnsHeard < 2) fails.push(`only ${out.userTurnsHeard} user turns transcribed`);
  if (calls.turn < 2 || calls.speak < 2) fails.push("the partner did not reply");
  if (out.liveSec !== 0) fails.push("budget mode used live minutes");
  if (errors.length) fails.push(`page errors: ${errors.join(" | ").slice(0, 200)}`);
  out.pass = fails.length === 0;
  out.fails = fails;
  ok = out.pass;
  mkdirSync(join(root, "test-results"), { recursive: true });
  writeFileSync(join(root, "test-results/budget-mode.json"), JSON.stringify(out, null, 2));
  console.log(`${ok ? "PASS" : "FAIL"} budget mode: ${JSON.stringify(out)}`);
} catch (e) {
  console.log(`FAIL ${String(e).slice(0, 300)} calls ${JSON.stringify(calls)} errors ${errors.join(" | ").slice(0, 200)}`);
} finally {
  await browser.close();
  server.kill();
}
process.exit(ok ? 0 : 1);
