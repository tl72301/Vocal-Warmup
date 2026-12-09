// A keyboard-only run-through. No mouse, no touch: Tab, Shift+Tab,
// arrows, Space and Enter only, through a real session (test voice, recorded
// speech as the mic), then the scorecard, History and Settings. At every stop
// the focused control must show a visible focus ring.
//
//   npm run build && node tests/e2e/keyboard.mjs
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
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
await ctx.grantPermissions(["microphone"], { origin: base });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const kb = page.keyboard;
const steps = [];
let ok = true;

/** What has focus, in words, and whether its focus ring can be seen. */
const focused = () =>
  page.evaluate(() => {
    const el = document.activeElement;
    if (!el || el === document.body) return { name: "(nothing)", ring: false, tag: "" };
    const name = (el.getAttribute("aria-label") || el.closest("label")?.textContent || el.textContent || el.getAttribute("placeholder") || el.tagName).trim().replace(/\s+/g, " ").slice(0, 60);
    const ring = [el, el.closest("label"), el.nextElementSibling].filter(Boolean).some((c) => {
      const cs = getComputedStyle(c);
      return cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) >= 2;
    });
    return { name, ring, tag: el.tagName.toLowerCase(), type: el.getAttribute("type"), checked: el.checked ?? null };
  });

/** Press Tab (or Shift+Tab) until the focused control's name matches. */
async function tabTo(pattern, { back = false, max = 40 } = {}) {
  for (let i = 0; i < max; i++) {
    await kb.press(back ? "Shift+Tab" : "Tab");
    const f = await focused();
    if (pattern.test(f.name)) {
      const pass = f.ring;
      ok &&= pass;
      steps.push({ step: `focus ${pattern}`, focused: f.name, ring: f.ring, pass });
      console.log(`${pass ? "ok  " : "FAIL"} focus on "${f.name}"${f.ring ? "" : " (no visible focus ring)"}`);
      return f;
    }
  }
  ok = false;
  steps.push({ step: `focus ${pattern}`, pass: false });
  console.log(`FAIL could not reach ${pattern} with the keyboard`);
  return null;
}
function check(label, pass, extra = "") {
  ok &&= !!pass;
  steps.push({ step: label, pass: !!pass });
  console.log(`${pass ? "ok  " : "FAIL"} ${label}${extra ? ` ${extra}` : ""}`);
}

try {
  // ---- Home
  await page.goto(`${base}/?voice=mock`, { waitUntil: "load" });
  await page.waitForTimeout(800);
  await tabTo(/^Presentation$/);
  await kb.press("ArrowRight");
  await kb.press("ArrowRight");
  await kb.press("ArrowRight");
  let f = await focused();
  check("arrow keys pick the mode (Something else)", /^Something else$/.test(f.name) && f.checked === true);
  await tabTo(/Key point 1/);
  await kb.type("Stay calm and clear");
  check("typing fills a key point", (await page.inputValue('[aria-label="Key point 1"]')) === "Stay calm and clear");
  await tabTo(/^Start my warm-up$/);
  await kb.press("Enter");

  // ---- Mic check
  await page.waitForFunction(() => [...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "I'm ready" && !b.disabled), null, { timeout: 40000 });
  f = await focused();
  check("the mic check takes focus when it appears", f.name !== "(nothing)");
  await tabTo(/^I'm ready$/);
  await kb.press("Enter");

  // ---- Session
  await page.waitForSelector('[aria-label="Rounds"]', { timeout: 15000 });
  await page.waitForTimeout(2500);
  await tabTo(/^Pause$/);
  await kb.press("Enter");
  await page.waitForTimeout(600);
  f = await focused();
  check("Pause becomes Resume and keeps focus", /^Resume$/.test(f.name) && f.ring);
  await kb.press("Enter");
  await page.waitForTimeout(600);
  f = await focused();
  check("Resume becomes Pause and keeps focus", /^Pause$/.test(f.name));
  await tabTo(/^Skip round$/);
  await kb.press("Enter");
  await page.waitForFunction(() => document.querySelector('[aria-label="Rounds"] [aria-current="step"]')?.textContent.includes("Speed"), null, { timeout: 5000 });
  check("Skip round moves to the next round", true);
  await page.waitForTimeout(4000);
  await tabTo(/^End$/);
  await kb.press("Enter");

  // ---- Scorecard
  await page.waitForFunction(() => !!window.__vocalWarmupResults, null, { timeout: 30000 });
  await page.waitForTimeout(800);
  f = await focused();
  check("the scorecard takes focus when it appears", f.name !== "(nothing)");
  await tabTo(/^Warm up again$/);
  await tabTo(/^Download my numbers$/);
  await tabTo(/^History$/, { back: true });
  await kb.press("Enter");

  // ---- History
  await page.waitForURL(/\/history/, { timeout: 10000 });
  await page.waitForTimeout(800);
  await tabTo(/^(Interview|Exam|Presentation|Something else)$/);
  await kb.press("ArrowLeft");
  f = await focused();
  check("arrow keys switch the History mode", f.checked === true);
  await tabTo(/^Settings$/, { back: true });
  await kb.press("Enter");

  // ---- Settings
  await page.waitForURL(/\/settings/, { timeout: 10000 });
  await page.waitForTimeout(800);
  await tabTo(/^Marin$/i);
  await kb.press("ArrowRight");
  check("arrow keys pick the voice", (await page.evaluate(() => JSON.parse(localStorage.getItem("on-deck:settings") || "{}").voice)) === "gleam");
  await tabTo(/^Captions/);
  await kb.press("Space");
  check("Space turns captions on", (await page.evaluate(() => JSON.parse(localStorage.getItem("on-deck:settings") || "{}").captions)) === true);
  await tabTo(/minutes a day/);
  await tabTo(/^Round chime/);
  await tabTo(/^Download my numbers$/);
  await tabTo(/^Delete my data$/);
  await kb.press("Enter");
  await tabTo(/^Keep it$/);
  await kb.press("Enter");
  check("Delete asks first, and Keep it cancels", await page.getByRole("button", { name: "Delete my data" }).isVisible());
  await tabTo(/Vocal Warmup/, { back: true });
  await kb.press("Enter");
  await page.waitForURL((u) => u.pathname === "/", { timeout: 10000 });
  check("the wordmark leads home", true);
  check("no page errors", errors.length === 0, errors.join(" | "));
} catch (e) {
  ok = false;
  console.log(`FAIL ${String(e).slice(0, 300)}`);
  steps.push({ step: "run", pass: false, error: String(e).slice(0, 300) });
} finally {
  mkdirSync(join(root, "test-results"), { recursive: true });
  writeFileSync(join(root, "test-results/keyboard.json"), JSON.stringify({ pass: ok, steps }, null, 2));
  await browser.close();
  server.kill();
}
console.log(ok ? "\nKeyboard-only run-through passed." : "\nKeyboard-only run-through FAILED.");
process.exit(ok ? 0 : 1);
