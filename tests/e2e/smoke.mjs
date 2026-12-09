// Smoke test: page loads, Start opens the mic, the analyzer + Silero come up,
// and /api/live gets a real SDP answer from OpenAI. (Media cannot flow from the
// sandbox, so the session never reaches session.started here.)
import { createRequire } from "node:module";
// Needs Playwright with Chromium (npx playwright install chromium).
const { chromium } = createRequire(import.meta.url)("playwright");
const base = process.env.BASE_URL ?? "http://localhost:3000";
const out = process.env.SHOT_DIR ?? ".";
const model = process.env.MODEL ?? "gpt-live-1.1";
const browser = await chromium.launch({
  args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--autoplay-policy=no-user-gesture-required"],
});
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
await ctx.grantPermissions(["microphone"], { origin: base });
const page = await ctx.newPage();
const logs = [];
page.on("console", (m) => logs.push(`[${m.type()}] ${m.text()}`));
page.on("pageerror", (e) => logs.push(`[pageerror] ${e.message}`));
const apiResults = [];
page.on("response", async (r) => {
  if (r.url().includes("/api/")) {
    const body = await r.json().catch(() => ({}));
    apiResults.push({ url: r.url().replace(base, ""), status: r.status(), sessionId: body.sessionId, createMs: body.createMs, error: body.error, sdpHasCandidates: typeof body.sdp === "string" ? (body.sdp.match(/a=candidate/g) || []).length : null, candidates: typeof body.sdp === "string" ? body.sdp.split("\n").filter(l => l.startsWith("a=candidate")).map(l => l.trim()) : [] });
  }
});
await page.goto(base, { waitUntil: "networkidle" });
await page.screenshot({ path: `${out}/smoke-idle.png` });
if (model !== "gpt-live-1.1") await page.getByRole("radio", { name: /Realtime/ }).click();
await page.getByRole("button", { name: "Start conversation" }).click();
await page.waitForTimeout(6000);
await page.screenshot({ path: `${out}/smoke-starting.png` });
const frames = await page.evaluate(() => document.querySelector("canvas")?.width ?? 0);
console.log(JSON.stringify({ apiResults, canvasWidth: frames, logs: logs.slice(-20) }, null, 2));
await browser.close();
