// Three waits a person feels, measured in the browser with the test voice (no paid calls):
//   1. page load → an actionable Start button on screen
//   2. microphone permission granted → the mic check ready ("I'm ready"), and
//      "I'm ready" → the first prompt you hear (the countdown is part of it)
//   3. the end of the Speed round → the first Game speed question you hear
// Permission is granted automatically here, so no human time is in these numbers; in a
// real browser the permission prompt and the mic check's "say something" come on top.
// The test voice answers at once: the real voice adds its own connection time.
//
//   npm run build && node tests/e2e/build-conversation-mic.mjs && node tests/e2e/timings.mjs
//   ROOT=../other-checkout LABEL=before RUNS=2 node tests/e2e/timings.mjs
//
// Results go to test-results/timings/<label>.json.
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(import.meta.url)("playwright");
const here = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const root = resolve(process.env.ROOT ?? here);
const label = process.env.LABEL ?? "current";
const runs = Number(process.env.RUNS ?? 2);
const mic = join(here, "tests/timing/fixtures/build/conversation-mic.wav");
if (!existsSync(mic)) throw new Error("run: node tests/e2e/build-conversation-mic.mjs");
const out = join(here, "test-results/timings");
mkdirSync(out, { recursive: true });

const port = 3990 + Math.floor(Math.random() * 9);
const base = `http://localhost:${port}`;
const server = spawn("npx", ["next", "start", "-p", String(port)], { cwd: root, stdio: "ignore", detached: true, env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1", OPENAI_API_KEY: "sk-not-used" } });
for (let i = 0; i < 150; i++) {
  try {
    if ((await fetch(base)).ok) break;
  } catch {}
  await new Promise((r) => setTimeout(r, 200));
}

const browser = await chromium.launch({
  args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${mic}`, "--autoplay-policy=no-user-gesture-required"],
});
const results = [];
try {
  for (let n = 0; n < runs; n++) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    await ctx.route("**/api/{plan,transcribe,check,turn,speak}", (r) => r.fulfill({ status: 503, json: { error: "not in this test" } }));
    await ctx.addInitScript(() => {
      window.__t = {};
      // When the microphone was granted (the browser's promise resolves).
      const gum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = async (c) => {
        const s = await gum(c);
        window.__t.granted ??= performance.now();
        return s;
      };
      // When a Start button is actionable (enabled, and hydrated so a tap does something),
      // and whether it is inside the first viewport or needs scrolling to.
      const look = () => {
        const b = [...document.querySelectorAll("button")].find((x) => /^Start/.test(x.textContent.trim()) && !x.disabled && Object.keys(x).some((k) => k.startsWith("__reactProps")));
        const r = b?.getBoundingClientRect();
        if (r && r.width > 0) {
          window.__t.start = performance.now();
          window.__t.inFirstViewport = r.bottom <= innerHeight && r.top >= 0;
        } else requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
      // The session's own state (labels and booleans only), every 20 ms.
      window.__trace = [];
      let last = "";
      setInterval(() => {
        const l = window.__vocalWarmupLive;
        const key = `${l?.round}|${l?.aiSpeaking}`;
        if (l && key !== last) window.__trace.push({ t: performance.now(), round: l.round, ai: !!l.aiSpeaking });
        last = key;
      }, 20);
    });
    const page = await ctx.newPage();
    await page.goto(`${base}/?voice=mock&robot=1`, { waitUntil: "load" });
    await page.waitForFunction(() => window.__t.start !== undefined, null, { timeout: 30_000 });
    const [startAt, inFirstViewport] = await page.evaluate(() => [window.__t.start, window.__t.inFirstViewport]);
    const nav = await page.evaluate(() => performance.getEntriesByType("navigation")[0]?.loadEventEnd ?? null);
    // A second's pause, like a person reading, then Start.
    await page.waitForTimeout(1000);
    await page.getByRole("button", { name: /^Start/ }).first().click();
    await page.waitForFunction(() => [...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "I'm ready" && !b.disabled), null, { timeout: 60_000 });
    const readyAt = await page.evaluate(() => performance.now());
    const granted = await page.evaluate(() => window.__t.granted ?? null);
    await page.getByRole("button", { name: "I'm ready" }).click();
    const clickedAt = await page.evaluate(() => performance.now());
    await page.waitForFunction(() => window.__trace.some((x) => x.round === "loosen" && x.ai), null, { timeout: 60_000 });
    // Straight on to Speed, then let it run to its end, as it would.
    await page.getByRole("button", { name: "Skip round" }).click();
    await page.waitForFunction(() => window.__trace.some((x) => x.round === "game" && x.ai), null, { timeout: 180_000 });
    const trace = await page.evaluate(() => window.__trace);
    await page.getByRole("button", { name: "End" }).click().catch(() => undefined);
    await ctx.close();
    const firstPrompt = trace.find((x) => x.round === "loosen" && x.ai)?.t;
    const gameAt = trace.find((x) => x.round === "game")?.t;
    const gameHeard = trace.find((x) => x.round === "game" && x.ai)?.t;
    const r = {
      run: n + 1,
      loadToStartSec: +(startAt / 1000).toFixed(2),
      startInFirstViewport: inFirstViewport,
      loadEventSec: nav === null ? null : +(nav / 1000).toFixed(2),
      grantedToMicCheckReadySec: granted === null ? null : +((readyAt - granted) / 1000).toFixed(2),
      readyToFirstPromptSec: firstPrompt === undefined ? null : +((firstPrompt - clickedAt) / 1000).toFixed(2),
      speedEndToGameQuestionSec: gameAt === undefined || gameHeard === undefined ? null : +((gameHeard - gameAt) / 1000).toFixed(2),
    };
    results.push(r);
    console.log(JSON.stringify(r));
  }
} finally {
  await browser.close();
  process.kill(-server.pid); // the whole group: npx leaves next-server behind otherwise
}
const med = (k) => {
  const v = results.map((r) => r[k]).filter((x) => typeof x === "number").sort((a, b) => a - b);
  return v.length ? v[Math.floor(v.length / 2)] : null;
};
const summary = { label, voice: "test voice (mock)", runs: results, median: Object.fromEntries(Object.keys(results[0] ?? {}).filter((k) => k !== "run").map((k) => [k, med(k)])) };
writeFileSync(join(out, `${label}.json`), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary.median));
