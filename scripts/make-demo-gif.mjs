// The README's demo GIF: Home, then a storyboard of the session from the screen
// gallery (fixed states, real transitions), recorded in headless Chromium and
// converted with ffmpeg.
//
//   npm run build && node scripts/make-demo-gif.mjs
import { createRequire } from "node:module";
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(import.meta.url)("playwright");
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, ".github/demo.gif");
const port = 3300 + Math.floor(Math.random() * 300);
const base = `http://localhost:${port}`;
const server = spawn("npx", ["next", "start", "-p", String(port)], { cwd: root, stdio: "ignore", env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1", VOCAL_WARMUP_DEV: "1" } });
for (let i = 0; i < 100; i++) {
  try { if ((await fetch(base)).ok) break; } catch {}
  await new Promise((r) => setTimeout(r, 200));
}

const STORY = ["preflight-listening", "preflight-ready", "countdown", "live-loosen", "live-sprint", "live-question", "live-game", "live-sharp", "live-lockin", "closing", "summary"];
const STEP = 2300;
const dir = mkdtempSync(join(tmpdir(), "vocal-warmup-gif-"));
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, recordVideo: { dir, size: { width: 390, height: 844 } } });
await ctx.addInitScript(() => {
  try {
    localStorage.setItem("on-deck:setup", JSON.stringify({ mode: "presentation", material: "Fewer meetings, better decisions: a ten-minute talk to the operations leadership team. Pilot results: meeting hours down 40%…", keyPoints: ["Status meetings repeat the dashboards", "The pilot cut meeting hours by 40%", "Approve a one-quarter rollout"], presentationTargetSec: 60 }));
  } catch {}
});
const page = await ctx.newPage();
await page.goto(`${base}/?voice=mock`, { waitUntil: "load" });
await page.waitForTimeout(2600);
await page.goto(`${base}/dev/screens?s=${STORY.join(",")}&t=${STEP}`, { waitUntil: "load" });
await page.waitForTimeout(STORY.length * STEP + 1800);
await ctx.close();
await browser.close();
server.kill();

const video = join(dir, readdirSync(dir).find((f) => f.endsWith(".webm")));
const filters = "fps=10,scale=300:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=96:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle";
// Skip the first moment (the page settling before the saved form loads).
execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-ss", "0.9", "-i", video, "-vf", filters, "-loop", "0", out]);
console.log(out, (statSync(out).size / 1e6).toFixed(2) + " MB");
