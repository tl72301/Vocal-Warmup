// Screenshots of every screen state from the gallery (/dev/screens) plus Home,
// History and Settings, at phone size. No session runs: the states are fixtures.
//
//   npm run build && node tests/e2e/screens.mjs [outDir] [only,comma,list]
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(import.meta.url)("playwright");
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const out = resolve(process.argv[2] ?? join(root, "test-results/screenshots"));
const only = (process.argv[3] ?? "").split(",").filter(Boolean);
mkdirSync(out, { recursive: true });

const port = 3300 + Math.floor(Math.random() * 300);
const base = `http://localhost:${port}`;
const server = spawn("npx", ["next", "start", "-p", String(port)], { cwd: root, stdio: "ignore", env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1", VOCAL_WARMUP_DEV: "1" } });
for (let i = 0; i < 100; i++) {
  try { if ((await fetch(base)).ok) break; } catch {}
  await new Promise((r) => setTimeout(r, 200));
}

const STATES = ["preflight-listening", "preflight-ready", "countdown", "live-loosen", "live-sprint", "live-question", "live-game", "live-sharp", "live-lockin", "live-paused", "closing", "summary", "summary-reviewed", "summary-low", "summary-unheard", "summary-saved", "summary-unscored", "live-check", "live-check-answer", "live-rest", "summary-proof", "summary-rest", "summary-too-late", "summary-partial", "summary-lockin-only", "summary-unmeasured", "summary-extra", "summary-save-failed", "summary-checking", "summary-check-failed", "live-reconnect", "live-crowded"];
const PAGES = [
  ["home", "/?voice=mock"],
  ...STATES.map((k) => [k, `/dev/screens?s=${k}`]),
  ["history", "/history"],
  ["settings", "/settings"],
];

const browser = await chromium.launch();
// WIDTH / HEIGHT / TAG: e.g. WIDTH=1280 HEIGHT=800 TAG=desktop- for the desktop layout.
const W = Number(process.env.WIDTH ?? 390);
const H = Number(process.env.HEIGHT ?? 844);
const tag = process.env.TAG ?? "";
// PREFIX: a file-name prefix, so a later run's screenshots don't overwrite an earlier one's.
const prefix = process.env.PREFIX ?? "screen";
const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: W > 600 ? 1 : 2 });
// PALETTE / EDGE: the look a person can pick in Settings, e.g. PALETTE=night EDGE=stitch PREFIX=night.
if (process.env.PALETTE || process.env.EDGE) {
  await ctx.addInitScript((look) => {
    try { localStorage.setItem("on-deck:settings", JSON.stringify(look)); } catch {}
  }, { palette: process.env.PALETTE, edge: process.env.EDGE });
}
// Something to show on Home and History: a few stored sessions and a filled-in form.
await ctx.addInitScript(() => {
  try {
    if (!localStorage.getItem("on-deck:setup")) {
      localStorage.setItem("on-deck:setup", JSON.stringify({ mode: "interview", material: "Senior Product Designer, Patient Experience — Brightwell Health. Lead design for booking, rescheduling and reminders across iOS, Android and web…", keyPoints: ["I design for patients who find apps hard", "I use research and data together", "I help designers grow"], presentationTargetSec: 60 }));
    }
  } catch {}
});
// Seed a few finished sessions through the app's own store, so Home and History have something to show.
{
  const page = await ctx.newPage();
  await page.goto(base + "/?voice=mock", { waitUntil: "load" });
  await page.waitForFunction(() => !!window.__vocalWarmupTest, null, { timeout: 15000 });
  await page.evaluate(async () => {
    const mk = (id, daysAgo, warmup, gain, starts, proof = null, kind = "warmup") => {
      const t = Date.now() - daysAgo * 86400000;
      const log = [];
      const rounds = [["loosen", 0], ["speed", 150000], ["game", 270000], ["lockin", 510000]];
      const per = Math.ceil(starts.length / 4);
      starts.forEach((sec, i) => {
        const r = rounds[Math.min(3, Math.floor(i / per))];
        if (i % per === 0) log.push({ t: r[1], type: "note", data: { round: r[0] } });
        const at = r[1] + 6000 + (i % per) * 15000;
        log.push({ t: at, type: "response_start", at: at / 1000, data: { seconds: sec } });
      });
      return {
        id, mode: "interview", lengthMin: 10, startedAt: t, endedAt: t + 600000, plannedSec: 600, ranSec: 600.8, reason: "time",
        scorecard: { warmup, gain, medianResponseSec: starts[Math.floor(starts.length / 2)], answersScored: 9, paceWpm: 150, sub: { speed: warmup + 4, flow: warmup - 3, recall: 63, opener: 88 }, weights: { speed: 0.35, flow: 0.25, recall: 0.15, opener: 0.25 } },
        thresholds: { tFast: 0.5, tSlow: 3, paceLow: 120, paceHigh: 170, paceFalloff: 40, longPauseSec: 2, pausesPerMinZero: 4, recallPer30s: 8 },
        sprints: [], log, liveSec: 0, voiceModel: "mock", proof, kind,
      };
    };
    await window.__vocalWarmupTest.saveSession(mk("seed-1", 6, 58, 6, [3.1, 2.8, 2.9, 2.4, 2.2, 2.3, 1.9, 2.0, 1.8, 1.9, 1.6, 1.7], { before: 4, after: 4 }));
    await window.__vocalWarmupTest.saveSession(mk("seed-2", 2, 66, 9, [2.7, 2.5, 2.2, 2.3, 1.8, 1.9, 1.5, 1.6, 1.3, 1.4, 1.2, 1.1], { before: 4, after: 5 }));
    await window.__vocalWarmupTest.saveSession(mk("seed-3", 0.01, 74, 12, [2.6, 2.2, 2.4, 1.9, 1.6, 1.4, 1.3, 1.1, 1.0, 0.9, 0.8, 0.7], { before: 5, after: 5 }));
    // A rest session: the two number checks with quiet time between, for comparison.
    const rest = mk("seed-rest", 1, null, null, [], { before: 4, after: 4 }, "rest");
    rest.scorecard = { warmup: null, gain: null, medianResponseSec: null, answersScored: 0, paceWpm: null, sub: { speed: null, flow: null, recall: null, opener: null }, weights: { speed: 0.35, flow: 0.25, recall: 0.15, opener: 0.25 } };
    await window.__vocalWarmupTest.saveSession(rest);
  });
  await page.close();
}
let failed = false;
for (const [name, path] of PAGES) {
  if (only.length && !only.includes(name)) continue;
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const res = await page.goto(base + path, { waitUntil: "load" });
  if (!res || res.status() >= 400) { failed = true; console.log(`FAILED ${name}: ${res?.status()}`); await page.close(); continue; }
  await page.waitForTimeout(700);
  if (name === "home") await page.getByRole("button", { name: "In 30 min" }).click().catch(() => {});
  await page.waitForTimeout(name.startsWith("live") || name === "closing" ? 2300 : 700);
  const full = ["home", "history", "settings"].includes(name) || name.startsWith("summary");
  await page.screenshot({ path: join(out, `${prefix}-${tag}${name}.png`), fullPage: full });
  if (errors.length) { failed = true; console.log(`ERRORS ${name}: ${errors.join(" | ")}`); } else console.log(`ok ${name}`);
  await page.close();
}
await browser.close();
server.kill();
process.exit(failed ? 1 : 0);
