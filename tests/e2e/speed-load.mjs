// How the Speed round's recorded clips load on a slow connection with a cold cache:
// requests and bytes during the round, the time from the round's start to the first
// clip you hear, to the sprint's "Go", the silent gaps in between, and how many clips
// later in the round had to wait for the network. The test voice,
// no paid calls. Compares builds: point ROOT at another checkout with its own build.
//
//   npm run build && node tests/e2e/build-conversation-mic.mjs && node tests/e2e/speed-load.mjs
//   ROOT=../other-checkout LABEL=before RUNS=3 node tests/e2e/speed-load.mjs
//
// Results go to test-results/speed-load/<label>.json.
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(import.meta.url)("playwright");
const here = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const root = resolve(process.env.ROOT ?? here);
const label = process.env.LABEL ?? "current";
const runs = Number(process.env.RUNS ?? 3);
const mic = join(here, "tests/timing/fixtures/build/conversation-mic.wav");
if (!existsSync(mic)) throw new Error("run: node tests/e2e/build-conversation-mic.mjs");
const out = join(here, "test-results/speed-load");
mkdirSync(out, { recursive: true });

// A slow mobile connection: 1.6 Mbit/s down, 150 ms round trip.
const NETWORK = { offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 };

const port = 3900 + Math.floor(Math.random() * 90);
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
    const ctx = await browser.newContext();
    // Each clip's id when it's ready to play (fetched and decoded) and when it starts playing.
    // A clip that starts the moment it's ready was waited for: a gap made by the network.
    await ctx.addInitScript(() => {
      window.__clips = [];
      const bufUrl = new WeakMap();
      const audioUrl = new WeakMap();
      const realFetch = window.fetch;
      window.fetch = async (u, ...a) => {
        const r = await realFetch(u, ...a);
        if (String(u).includes("/audio/prompts/")) {
          const read = r.arrayBuffer.bind(r);
          r.arrayBuffer = async () => {
            const b = await read();
            bufUrl.set(b, String(u).split("/").pop());
            return b;
          };
        }
        return r;
      };
      const decode = BaseAudioContext.prototype.decodeAudioData;
      BaseAudioContext.prototype.decodeAudioData = function (b, ...a) {
        const id = bufUrl.get(b);
        return decode.call(this, b, ...a).then((buf) => {
          if (id) {
            audioUrl.set(buf, id);
            window.__clips.push({ id, ready: performance.now() });
          }
          return buf;
        });
      };
      const start = AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start = function (...a) {
        const id = this.buffer && audioUrl.get(this.buffer);
        if (id) window.__clips.push({ id, play: performance.now() });
        return start.apply(this, a);
      };
    });
    const page = await ctx.newPage();
    // Paid routes are never called by the test voice; answer them anyway, at no cost.
    await ctx.route("**/api/{plan,transcribe,check,turn,speak}", (r) => r.fulfill({ status: 503, json: { error: "not in this test" } }));
    await page.goto(`${base}/?voice=mock&robot=1`, { waitUntil: "load" });
    await page.waitForTimeout(600);
    await page.getByRole("button", { name: /^Start/ }).first().click();
    await page.waitForFunction(() => [...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "I'm ready" && !b.disabled), null, { timeout: 60_000 });
    await page.getByRole("button", { name: "I'm ready" }).click();
    await page.waitForFunction(() => window.__vocalWarmupLive?.round === "loosen", null, { timeout: 30_000 });
    // From here the clips are what's measured: a cold cache and a slow connection.
    const cdp = await ctx.newCDPSession(page);
    await cdp.send("Network.enable");
    await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
    await cdp.send("Network.emulateNetworkConditions", NETWORK);
    const clips = [];
    const started = new Map();
    cdp.on("Network.requestWillBeSent", (e) => e.request.url.includes("/audio/prompts/") && started.set(e.requestId, { url: e.request.url, t: e.timestamp }));
    cdp.on("Network.loadingFinished", (e) => {
      const s = started.get(e.requestId);
      if (s) clips.push({ id: s.url.split("/").pop(), start: s.t, end: e.timestamp, bytes: e.encodedDataLength });
    });
    // Watch the session's own state (labels and booleans only) every 20 ms.
    await page.evaluate(() => {
      window.__trace = [];
      let last = "";
      setInterval(() => {
        const l = window.__vocalWarmupLive;
        const key = `${l?.round}|${l?.speed}|${l?.aiSpeaking}`;
        if (key !== last) window.__trace.push({ t: performance.now(), round: l?.round ?? null, speed: l?.speed ?? null, ai: !!l?.aiSpeaking });
        last = key;
      }, 20);
    });
    await page.getByRole("button", { name: "Skip round" }).click();
    await page.waitForFunction(() => window.__trace.some((x) => x.speed === "sprint"), null, { timeout: 90_000 }).catch(() => undefined);
    // Then the rest of the round: the quick questions after the sprint.
    await page.waitForFunction(() => window.__vocalWarmupLive?.round && window.__vocalWarmupLive.round !== "speed", null, { timeout: 120_000 }).catch(() => undefined);
    const trace = await page.evaluate(() => window.__trace);
    const timing = await page.evaluate(() => window.__clips);
    await page.getByRole("button", { name: "End" }).click().catch(() => undefined);
    await ctx.close();

    const t0 = trace.find((x) => x.round === "speed")?.t;
    const heard = trace.find((x) => x.round === "speed" && x.ai)?.t;
    const sprint = trace.find((x) => x.speed === "sprint")?.t;
    // Silence between the first clip and "Go": the time nothing was playing.
    let silent = 0;
    for (let i = 0; i < trace.length - 1; i++) {
      const a = trace[i];
      if (heard !== undefined && sprint !== undefined && a.t >= heard && a.t < sprint && a.round === "speed" && !a.ai) silent += Math.min(trace[i + 1].t, sprint) - a.t;
    }
    const firstReq = Math.min(...clips.map((c) => c.start));
    const r = {
      run: n + 1,
      requests: clips.length,
      kB: Math.round(clips.reduce((a, c) => a + c.bytes, 0) / 1024),
      firstClipHeardSec: t0 !== undefined && heard !== undefined ? +((heard - t0) / 1000).toFixed(2) : null,
      goSec: t0 !== undefined && sprint !== undefined ? +((sprint - t0) / 1000).toFixed(2) : null,
      silentBeforeGoSec: +(silent / 1000).toFixed(2),
      introLoadedSec: (() => {
        const c = clips.find((x) => x.id.startsWith("line-sprint-intro"));
        return c ? +(c.end - firstReq).toFixed(2) : null;
      })(),
      clipsWithinFirst10s: clips.filter((c) => c.start - firstReq < 10).length,
      // After the first clip: plays that had to wait for the network (started within 50 ms of being ready).
      waitedForNetwork: timing.filter((p) => p.play !== undefined).slice(1).filter((p) => {
        const ready = timing.find((x) => x.id === p.id && x.ready !== undefined)?.ready;
        return ready !== undefined && p.play - ready < 50;
      }).length,
      clipsPlayed: timing.filter((p) => p.play !== undefined).length,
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
const summary = { label, network: "1.6 Mbit/s down, 150 ms, cache off", runs: results, median: Object.fromEntries(["requests", "kB", "firstClipHeardSec", "goSec", "silentBeforeGoSec", "introLoadedSec", "clipsWithinFirst10s", "waitedForNetwork", "clipsPlayed"].map((k) => [k, med(k)])) };
writeFileSync(join(out, `${label}.json`), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary.median));
