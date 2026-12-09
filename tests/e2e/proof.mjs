// Proof mode, end to end, in real time: a Quick warm-up with the two number
// checks, and a rest session (two checks with quiet time between). Test voice,
// recorded speech as the mic (so the digit answers are wrong by design: this
// run checks the flow and the clock, not the scoring; tests/proof/digits.gate.ts
// checks the scoring path with real spoken digits).
//
//   npm run build && OPENAI_API_KEY=sk-dummy NODE_USE_ENV_PROXY=1 node tests/e2e/proof.mjs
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

async function runOne(kind) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  await ctx.grantPermissions(["microphone"], { origin: base });
  await ctx.addInitScript(() => localStorage.setItem("on-deck:settings", JSON.stringify({ proof: true })));
  const page = await ctx.newPage();
  const errors = [];
  let transcribes = 0;
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("response", (r) => new URL(r.url()).pathname === "/api/transcribe" && transcribes++);
  await page.goto(`${base}/?voice=mock`, { waitUntil: "load" });
  await page.waitForTimeout(800);
  await page.getByRole("radio", { name: "Something else" }).check({ force: true });
  await page.getByRole("radio", { name: "5 minutes", exact: true }).check({ force: true });
  await page.getByRole("button", { name: kind === "rest" ? "Run a rest session instead" : "Start my warm-up" }).click();
  await page.waitForFunction(() => [...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "I'm ready" && !b.disabled), null, { timeout: 40000 });
  await page.getByRole("button", { name: "I'm ready" }).click();
  await page.waitForSelector('[aria-label="Rounds"]', { timeout: 15000 });
  const t0 = Date.now();
  const shots = kind === "rest" ? [[20, "check"], [120, "rest"]] : [[20, "check"]];
  for (;;) {
    if (await page.evaluate(() => !!window.__vocalWarmupResults)) break;
    const el = (Date.now() - t0) / 1000;
    while (shots.length && el >= shots[0][0]) await page.screenshot({ path: join(root, `test-results/screenshots/proof-${kind}-${shots.shift()[1]}.png`) });
    if (el > 9 * 60) throw new Error(`${kind}: did not finish`);
    await page.waitForTimeout(500);
  }
  const r = await page.evaluate(() => window.__vocalWarmupResults);
  await page.waitForTimeout(1200);
  await page.screenshot({ path: join(root, `test-results/screenshots/proof-${kind}-scorecard.png`), fullPage: true });
  await ctx.close();
  const out = {
    kind, planKind: r.planKind, plannedSec: r.plannedSec, ranSec: +r.ranSec.toFixed(2), offsetSec: +r.offsetSec.toFixed(2), reason: r.reason, roundsRun: r.roundsRun,
    proof: r.proof, proofTrials: r.gameSummary.proofTrials, voiceConnections: r.gameSummary.voiceConnections, answersScored: r.scorecard.answersScored, transcribes, pageErrors: errors,
  };
  const fails = [];
  if (Math.abs(out.offsetSec) > 10) fails.push(`ended ${out.offsetSec}s off plan`);
  if (out.reason !== "time") fails.push(`reason ${out.reason}`);
  const want = kind === "rest" ? ["check1", "rest", "check2"] : ["check1", "loosen", "speed", "game", "lockin", "check2"];
  if (out.roundsRun.join() !== want.join()) fails.push(`rounds ${out.roundsRun.join(">")}`);
  if (out.plannedSec !== 420) fails.push(`planned ${out.plannedSec}s, expected 420`);
  if (!out.proof) fails.push("no number-check result");
  if (out.proofTrials < 2) fails.push(`only ${out.proofTrials} trials ran`);
  if (kind === "rest" && out.voiceConnections !== 0) fails.push("a rest session connected a voice");
  if (kind === "rest" && out.answersScored !== 0) fails.push("a rest session scored answers");
  if (errors.length) fails.push(`page errors: ${errors.join(" | ").slice(0, 200)}`);
  out.pass = fails.length === 0;
  out.fails = fails;
  return out;
}

let ok = true;
try {
  const kinds = (process.env.ONLY ?? "warmup,rest").split(",");
  const results = await Promise.all(kinds.map((k) => runOne(k).catch((e) => ({ kind: k, pass: false, fails: [String(e).slice(0, 300)] }))));
  for (const r of results) {
    ok &&= r.pass;
    console.log(`${r.pass ? "PASS" : "FAIL"} proof ${r.kind}: ${JSON.stringify(r)}`);
  }
  mkdirSync(join(root, "test-results"), { recursive: true });
  for (const r of results) writeFileSync(join(root, `test-results/proof-${r.kind}.json`), JSON.stringify(r, null, 2));
} finally {
  await browser.close();
  server.kill();
}
process.exit(ok ? 0 : 1);
