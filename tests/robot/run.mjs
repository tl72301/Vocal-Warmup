// Whole warm-ups driven by the automated speaker (tests/robot/speaker.js),
// checked with the numbers-file checker (scripts/check-numbers.ts). Each
// scenario replays something a real session hit:
//
//   pause  a pitch with a 4-second pause early on (the partner may jump in;
//          the speaker carries on), then a long answer that needs moving on
//   echo   the partner's voice leaking into the mic as it starts each round,
//          an opening, then the same long answer
//   resume Pause pressed 6 s into a long opening and Resume 3 s later, the
//          opening carried on; the long answer then runs into the round's
//          last 30 s (no move-on there) and the partner wraps up
//   short  the way many people really answer: an opening line, replies of a
//          sentence or two, a four-second think before one of them, and one
//          idea in Lock in (no points typed); nothing is moved on or cut into
//
// STUB=1 answers the paid routes (/api/plan, /api/transcribe, /api/check) in
// the browser with fixed replies, so a run with the test voice costs nothing.
//
// With the test voice (default) it runs here against `next start`; with
// VOICE=live and BASE_URL it talks to the real voice on a deployment (each
// run costs a few minutes of live voice).
//
//   npm run build && OPENAI_API_KEY=sk-dummy NODE_USE_ENV_PROXY=1 node tests/robot/run.mjs
//   VOICE=live BASE_URL=https://… node tests/robot/run.mjs
//   ONLY=pause node tests/robot/run.mjs
//   STUB=1 ONLY=short node tests/robot/run.mjs
//
// Results, the numbers files and the speaker's log go to test-results/robot/.
import { createRequire } from "node:module";
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(import.meta.url)("playwright");
const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const out = join(root, "test-results/robot");
mkdirSync(out, { recursive: true });

const live = process.env.VOICE === "live";
let base = process.env.BASE_URL;
let server = null;
if (!base) {
  if (live) throw new Error("VOICE=live needs BASE_URL (a deployment with a key)");
  // 3700-3899: clear of the ports Chrome refuses to load (3659 is one).
  const port = 3700 + Math.floor(Math.random() * 200);
  base = `http://localhost:${port}`;
  server = spawn("npx", ["next", "start", "-p", String(port)], { cwd: root, stdio: "ignore", env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1" } });
  for (let i = 0; i < 150; i++) {
    try {
      if ((await fetch(base)).ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
}

const COMMON = {
  loosen: ["loosen1", "loosen2", "loosen3", "loosen4"],
  speed: ["speed1", "speed2", "speed3", "speed4", "speed5", "speed6"],
  sprint: "sprint",
  // Lock in asks for three points: all three, then shorter, the way a person would.
  lockin: [["lock1", 1.2, "lock2", 1.2, "lock3"], ["lock2"], ["lock3"]],
  // The first answer runs about 50 s with short breaths; the rest are short.
  game: [["long", 0.4, "short1", 0.4, "short3"], ["short2"], ["short4"], ["speed2"], ["speed5"]],
};
const SCENARIOS = {
  pause: { echo: false, plan: { ...COMMON, opening: ["pitch1", 4, "pitch2"] } },
  echo: { echo: true, plan: { ...COMMON, opening: ["opening", 0.5, "loosen2"] } },
  // The first answer (38 s) starts about 50 s in: its window runs out in the last 30 s, and it ends before the wind-down's end.
  resume: { echo: false, plan: { ...COMMON, opening: ["pitch1", { pause: 3 }, "pitch2", 0.6, "opening"], game: [["long"], ["short2"], ["short4"], ["speed2"]] } },
  // A leading number is a silence before the first clip. The speaker's own reply delay is about 2 s,
  // so 2 more makes a four-second think (5 s would be a freeze).
  short: { echo: false, plan: { ...COMMON, opening: ["short3"], game: [["short2"], [2, "short4"], ["short1"], ["speed2"], ["short3"], ["speed5"]], lockin: [["lock1"]] } },
};
const stub = !live && process.env.STUB === "1";
/** STUB=1: a question bank for the garden pitch, shaped like the planner's. */
const GARDEN_BANK = {
  source: "material",
  context: "A pitch to the neighbourhood council: a community garden on the empty lot at Elm and Third.",
  opener: "Start your pitch to the council.",
  questions: [
    ["easy", "Who would actually use the garden?", ["How many families?"]],
    ["easy", "What do you need from the council today?", ["For how long?"]],
    ["easy", "Where does the water come from?", ["What does that cost?"]],
    ["warmup", "How long has the lot been empty?", []],
    ["warmup", "Who's behind the idea?", []],
    ["warmup", "What's there now?", []],
    ["medium", "Who looks after it once it's built?", ["What if volunteers drop off?"]],
    ["medium", "What will the grant pay for?", []],
    ["medium", "What about parking on weekends?", []],
    ["hard", "What happens to empty beds?", []],
    ["hard", "What if the neighbours complain about noise?", []],
    ["hard", "Why a garden and not parking?", []],
    ["stretch", "What happens when the lease ends?", []],
    ["stretch", "Why should the city say yes this year?", []],
    ["stretch", "What would make you call it a success?", []],
  ].map(([difficulty, text, followUps]) => ({ difficulty, text, followUps })),
  keyPoints: ["The grant covers the build", "Water is already on the lot", "Sixty families get a bed"],
};
const only = process.env.ONLY?.split(",");
const runs = Object.entries(SCENARIOS).filter(([name]) => !only || only.includes(name));
const clips = [...new Set(Object.values(SCENARIOS).flatMap((s) => Object.values(s.plan).flat(2).filter((x) => typeof x === "string")).concat(["hello", "echo"]))];

const browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required", "--use-fake-ui-for-media-stream"] });

async function runOne(name, scenario) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, acceptDownloads: true });
  await context.grantPermissions(["microphone"], { origin: base });
  // The speaker's lines come from this folder, whatever site is under test.
  await context.route("**/__robot/clips/*.ogg", (route) => {
    const file = join(here, "clips", route.request().url().split("/").pop());
    route.fulfill({ status: 200, contentType: "audio/ogg", body: readFileSync(file) });
  });
  if (stub) {
    await context.route("**/api/plan", (r) => r.fulfill({ json: { bank: GARDEN_BANK } }));
    await context.route("**/api/transcribe", (r) => r.fulfill({ json: { text: "Tomatoes, carrots, beans, peas, lettuce, onions." } }));
    await context.route("**/api/check", (r) => {
      const body = JSON.parse(r.request().postData() ?? "{}");
      if (body.kind === "points") return r.fulfill({ json: { results: body.points.map((point) => ({ point, said: true })) } });
      if (body.kind === "segment") return r.fulfill({ json: { items: [body.chunk] } });
      return r.fulfill({ json: { results: (body.items ?? []).map((item) => ({ item, valid: true })) } });
    });
  }
  await context.addInitScript((c) => (window.__robotConfig = c), { clipBase: `${base}/__robot/clips`, clips, plan: scenario.plan, echo: scenario.echo, replyAfterSec: [0.8, 1.5] });
  await context.addInitScript({ path: join(here, "speaker.js") });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // EAGERNESS=low|medium|high: one reply timing for every voice connection (compare runs).
  const eagerness = /^(low|medium|high)$/.test(process.env.EAGERNESS ?? "") ? `&eagerness=${process.env.EAGERNESS}` : "";
  const query = (live ? "?robot=1" : "?robot=1&voice=mock&partner=messy") + eagerness;
  await page.goto(`${base}/${query}`, { waitUntil: "load" });
  await page.waitForTimeout(800);
  // The hosted demo has one mode and one length: nothing to choose there.
  const mode = page.getByRole("radio", { name: "Something else" });
  if (await mode.count()) await mode.click();
  const five = page.getByRole("radio", { name: "5 minutes", exact: true });
  if (await five.count()) await five.click();
  await page.getByLabel(/What should the questions be about/).fill(readFileSync(join(here, "garden.txt"), "utf8"));
  await page.waitForTimeout(500);
  await page.getByRole("button", { name: "Start my warm-up" }).click();
  // The mic check waits to hear the speaker say hello.
  const ready = page.getByRole("button", { name: "I'm ready" });
  await ready.waitFor({ timeout: 30000 });
  await page.waitForFunction(() => [...document.querySelectorAll("button")].some((b) => b.textContent?.includes("I'm ready") && !b.disabled && b.getAttribute("aria-disabled") !== "true"), null, { timeout: 30000 });
  await page.waitForTimeout(800);
  await ready.click();
  const t0 = Date.now();
  for (;;) {
    if (await page.evaluate(() => !!window.__vocalWarmupResults)) break;
    if (Date.now() - t0 > 9 * 60 * 1000) throw new Error(`${name}: did not finish`);
    await page.waitForTimeout(1000);
  }
  await page.waitForTimeout(1500);
  await page.screenshot({ path: join(out, `${name}-scorecard.png`), fullPage: true });
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download my numbers" }).first().click()]);
  const file = join(out, `${name}-numbers.json`);
  await download.saveAs(file);
  const said = await page.evaluate(() => window.__robotLog);
  writeFileSync(join(out, `${name}-speaker.json`), JSON.stringify(said, null, 1));
  for (const e of said.filter((e) => e.what === "missing")) errors.push(`the speaker had no clip "${e.name}"`);
  await context.close();

  // The checker's verdict, plus what this scenario is there to exercise.
  const c = spawnSync("npx", ["tsx", "scripts/check-numbers.ts", file, "--last", "--json"], { cwd: root, encoding: "utf8" });
  const [{ reports }] = JSON.parse(c.stdout);
  const r = reports[0];
  const problems = [...new Map([...r.notes, ...r.asRan, ...r.today].filter((x) => x.severity === "problem").map((x) => [x.text, x])).values()];
  const session = JSON.parse(readFileSync(file, "utf8")).sessions.at(-1);
  const game = session.timeline.filter((e) => e.type === "game");
  // Which model each voice connection got, and how readily it replied in a pause.
  const voices = session.timeline.filter((e) => e.type === "voice_connected" && e.data?.live).map((e) => `${e.data.live} ${e.data.eagerness ?? "?"}`);
  const codes = new Set([...r.notes, ...r.asRan].map((x) => x.code));
  const wants = [];
  wants.push(["the opening was heard", codes.has("opening")]);
  if (name === "resume") {
    wants.push(["the opening carried on after Pause", game.some((e) => e.data?.step === "ask" && e.data?.carryOn === true)]);
    // Early once the last exchange is over, or on time right after it when the last answer left no room.
    const lockAt = session.timeline.find((e) => e.type === "note" && e.data?.round === "lockin")?.t;
    const lastSound = session.timeline.filter((e) => (e.type === "ai_audio_end" || e.type === "speech_end") && lockAt !== undefined && e.t <= lockAt + 0.1).at(-1)?.t;
    const advanced = session.timeline.some((e) => e.type === "note" && e.data?.advance === "game");
    wants.push(["Lock in followed the last exchange without a long silence", advanced || (lockAt !== undefined && lastSound !== undefined && lockAt - lastSound <= 4.6)]);
  } else if (name === "short") {
    wants.push(["no short answer was moved on or cut into", !game.some((e) => e.data?.step === "move_on")]);
    wants.push(["the four-second think wasn't taken for a freeze", !game.some((e) => e.data?.step === "nudge")]);
    wants.push(["Game speed asked at least four questions", game.filter((e) => e.data?.step === "ask" || e.data?.step === "queue").length >= 4]);
  } else wants.push(["a long answer was moved on", game.some((e) => e.data?.step === "move_on")]);
  if (!live && name === "pause") wants.push(["the partner jumped into the opening", codes.has("partner_in_opening")]);
  if (!live && name === "echo") wants.push(["an echo reached the mic", codes.has("echo")]);
  const missed = wants.filter(([, ok]) => !ok).map(([w]) => w);
  // With the real voice, what it chooses to do varies: only the checker's problems fail a run.
  const pass = problems.length === 0 && (live || missed.length === 0) && errors.length === 0;
  return { name, pass, problems: problems.map((x) => x.text), missed, pageErrors: errors, report: r, ranSec: session.ranSec, plannedSec: session.plannedSec, reason: session.reason, voices };
}

let results = [];
try {
  results = await Promise.all(runs.map(([name, s]) => runOne(name, s).catch((e) => ({ name, pass: false, error: String(e) }))));
} finally {
  await browser.close();
  server?.kill();
}
writeFileSync(join(out, "results.json"), JSON.stringify(results, null, 2));
const lines = [];
for (const r of results) {
  lines.push(`${r.pass ? "PASS" : "FAIL"} ${r.name}${r.error ? `: ${r.error}` : `: ran ${r.ranSec} of ${r.plannedSec} s (${r.reason})${r.voices?.length ? `; voice ${r.voices.join(", ")}` : ""}`}`);
  for (const p of r.problems ?? []) lines.push(`  ✗ ${p}`);
  for (const m of r.missed ?? []) lines.push(`  ${live ? "·" : "✗"} didn't see: ${m}`);
  for (const e of r.pageErrors ?? []) lines.push(`  ✗ page error: ${e}`);
  for (const x of [...(r.report?.notes ?? []), ...(r.report?.asRan ?? [])]) if (x.severity === "note") lines.push(`  · ${x.text}`);
}
console.log(lines.join("\n"));
// On GitHub Actions, the same on the run's page.
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Robot warm-ups (${live ? "real voice" : "test voice"}, ${base})\n\n\`\`\`\n${lines.join("\n")}\n\`\`\`\n`);
process.exit(results.every((r) => r.pass) ? 0 : 1);
