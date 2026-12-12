// Accessibility pass, part 1: automated WCAG 2 A/AA checks (axe-core) on every
// screen and state, at phone and desktop width, plus a reduced-motion check.
//
//   npm run build && node tests/e2e/a11y.mjs
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const axeSource = readFileSync(require.resolve("axe-core/axe.min.js"), "utf8");
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

const port = 3300 + Math.floor(Math.random() * 300);
const base = `http://localhost:${port}`;
const server = spawn("npx", ["next", "start", "-p", String(port)], { cwd: root, stdio: "ignore", env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1", VOCAL_WARMUP_DEV: "1" } });
for (let i = 0; i < 100; i++) {
  try { if ((await fetch(base)).ok) break; } catch {}
  await new Promise((r) => setTimeout(r, 200));
}

const STATES = ["preflight-listening", "preflight-ready", "countdown", "live-loosen", "live-sprint", "live-question", "live-game", "live-sharp", "live-lockin", "live-paused", "closing", "summary", "summary-saved", "summary-unscored", "live-check", "live-check-answer", "live-rest", "summary-proof", "summary-rest", "summary-too-late", "summary-partial", "summary-lockin-only", "summary-unmeasured", "summary-extra", "summary-save-failed", "summary-checking", "summary-check-failed", "live-reconnect", "live-crowded"];
const PAGES = [["home", "/?voice=mock"], ...STATES.map((k) => [k, `/dev/screens?s=${k}`]), ["history", "/history"], ["settings", "/settings"]];
const SIZES = [["phone", 390, 844], ["desktop", 1280, 800]];

const browser = await chromium.launch();
const report = [];
let bad = 0;
for (const [size, width, height] of SIZES) {
  const ctx = await browser.newContext({ viewport: { width, height } });
  for (const [name, path] of PAGES) {
    const page = await ctx.newPage();
    await page.goto(base + path, { waitUntil: "load" });
    await page.waitForTimeout(name.startsWith("live") || name === "closing" ? 2300 : 900);
    await page.addScriptTag({ content: axeSource });
    const res = await page.evaluate(async () => {
      const r = await window.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] } });
      const small = [...document.querySelectorAll("p, li, span, label, a, button, input, textarea, td")]
        .filter((e) => e.offsetParent !== null && [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim().length > 24))
        .map((e) => ({ px: parseFloat(getComputedStyle(e).fontSize), text: e.textContent.trim().slice(0, 40) }))
        .filter((x) => x.px < 16);
      return {
        violations: r.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.slice(0, 3).map((n) => n.target.join(" ") + " :: " + (n.failureSummary || "").replace(/\s+/g, " ").slice(0, 160)) })),
        passes: r.passes.length,
        smallSentences: small,
        overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
      };
    });
    const line = { size, name, ...res };
    report.push(line);
    const problems = res.violations.length + res.smallSentences.length + (res.overflowX ? 1 : 0);
    bad += problems;
    console.log(`${problems ? "FAIL" : "ok  "} ${size} ${name}: ${res.passes} checks passed${res.violations.map((v) => `\n     ${v.impact} ${v.id}: ${v.help}\n       ${v.nodes.join("\n       ")}`).join("")}${res.smallSentences.length ? `\n     sentences under 16px: ${JSON.stringify(res.smallSentences.slice(0, 4))}` : ""}${res.overflowX ? "\n     page scrolls sideways" : ""}`);
    await page.close();
  }
  await ctx.close();
}

// Reduced motion: nothing keeps animating, and the edges only change with state.
{
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
  const page = await ctx.newPage();
  await page.goto(base + "/dev/screens?s=live-game", { waitUntil: "load" });
  await page.waitForTimeout(1200);
  const sample = () => page.evaluate(() => [...document.querySelectorAll("svg path")].map((p) => p.getAttribute("d")).join("|") + getComputedStyle(document.querySelector("[data-screen]")).getPropertyValue("--gap"));
  const a = await sample();
  await page.waitForTimeout(900);
  const b = await sample();
  const running = await page.evaluate(() => document.getAnimations().filter((x) => x.playState === "running").length);
  const still = a === b && running === 0;
  if (!still) bad++;
  console.log(`${still ? "ok  " : "FAIL"} reduced motion: the session screen holds still (${running} running animations)`);
  report.push({ name: "reduced-motion", still, running });
  await ctx.close();
}

await browser.close();
server.kill();
mkdirSync(join(root, "test-results"), { recursive: true });
writeFileSync(join(root, "test-results/a11y.json"), JSON.stringify(report, null, 2));
console.log(bad ? `\n${bad} problem(s)` : "\nAll screens pass.");
process.exit(bad ? 1 : 0);
