// The end of a warm-up keeps its measurements behind a tap. From the screen gallery
// (/dev/screens, fixtures, no session runs):
//  - before the tap, a warm-up with high numbers and one with low numbers read the same:
//    no score, chart, sub-scores, heard / not-heard marks, or offer that depends on them;
//  - the person's own points are in sight either way;
//  - one tap shows everything; Settings can show it right away instead;
//  - the microphone is mentioned only when next to nothing was heard from it.
//
//   npm run build && node tests/e2e/review.mjs
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(import.meta.url)("playwright");
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const out = join(root, "test-results/review");
mkdirSync(out, { recursive: true });

const port = 3300 + Math.floor(Math.random() * 300);
const base = `http://localhost:${port}`;
const server = spawn("npx", ["next", "start", "-p", String(port)], { cwd: root, stdio: "ignore", env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1", VOCAL_WARMUP_DEV: "1" } });
for (let i = 0; i < 100; i++) {
  try { if ((await fetch(base)).ok) break; } catch {}
  await new Promise((r) => setTimeout(r, 200));
}

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail && !ok ? `  (${detail})` : ""}`);
};

const browser = await chromium.launch();
const open = async (state, settings) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  if (settings) await ctx.addInitScript((v) => localStorage.setItem("on-deck:settings", JSON.stringify(v)), settings);
  const page = await ctx.newPage();
  await page.goto(`${base}/dev/screens?s=${state}`, { waitUntil: "load" });
  await page.getByRole("main", { name: "Scorecard" }).waitFor({ timeout: 15000 });
  await page.waitForTimeout(300);
  return { page, ctx };
};
const text = (page) => page.evaluate(() => document.querySelector("main").innerText.replace(/\s+/g, " ").trim());
/** What on the page is a measurement. */
const measurements = (page) =>
  page.evaluate(() => ({
    score: /Warm-up score/.test(document.body.innerText),
    chart: !!document.querySelector('main [role="img"][aria-label*="pause" i], main table'),
    subs: !!document.querySelector('[aria-label="Sub-scores"]'),
    marks: /Not heard this time|Heard|Couldn't be checked|Checking/.test(document.querySelector('[aria-label="Key points"]')?.parentElement?.innerText ?? ""),
    opening: /Your opening ran/.test(document.body.innerText),
    sprint: /\bnamed\b/.test(document.body.innerText),
    points: [...document.querySelectorAll('[aria-label="Key points"] li')].map((li) => li.innerText.trim()),
    buttons: [...document.querySelectorAll("main button")].map((b) => b.innerText.trim()),
  }));
const none = (m) => !m.score && !m.chart && !m.subs && !m.marks && !m.opening && !m.sprint;

try {
  // 1. Before the tap: nothing is measured on screen, and high and low numbers look the same.
  const hi = await open("summary");
  const lo = await open("summary-low");
  const mHi = await measurements(hi.page);
  const mLo = await measurements(lo.page);
  await hi.page.screenshot({ path: join(out, "end-before-review.png"), fullPage: true });
  check("before the tap: no score, chart, sub-scores, marks, opening length or drill counts", none(mHi) && none(mLo), JSON.stringify({ mHi, mLo }));
  check("their own points are in sight, as they wrote them", mHi.points.length === 3 && mHi.points[0] === "Status meetings repeat the dashboards", JSON.stringify(mHi.points));
  check("a warm-up with high numbers and one with low numbers read exactly the same", (await text(hi.page)) === (await text(lo.page)));
  check("the same buttons either way (no offer that only a low score brings)", JSON.stringify(mHi.buttons) === JSON.stringify(mLo.buttons), JSON.stringify({ hi: mHi.buttons, lo: mLo.buttons }));
  check("the headline is the simple close", /You're warmed up\./.test(await text(hi.page)) && /You're done\. Close this page whenever you're ready\./.test(await text(hi.page)));
  check("the review is offered, and nothing says it must be looked at", mHi.buttons.includes("Review this warm-up") && /There's no need to look/.test(await text(hi.page)));

  // 2. One tap shows it all.
  await hi.page.getByRole("button", { name: "Review this warm-up" }).click();
  await hi.page.waitForTimeout(300);
  const after = await measurements(hi.page);
  await hi.page.screenshot({ path: join(out, "end-after-review.png"), fullPage: true });
  check("after the tap: the score, the chart, the sub-scores and which points were heard", after.score && after.chart && after.subs && after.marks && after.sprint, JSON.stringify(after));
  check("the chart says a beat to think isn't a worse answer, and what counts in full", /A beat to think isn't a worse answer: up to two and a half seconds counts in full/.test(await text(hi.page)));
  check("the review button is gone once used", !after.buttons.includes("Review this warm-up"));
  await lo.page.getByRole("button", { name: "Review this warm-up" }).click();
  await lo.page.waitForTimeout(300);
  check("the low numbers are there for someone who asks, without a verdict", /\b41\b/.test(await text(lo.page)) && !/\b(poor|slow|bad|weak|worse than|low)\b/i.test(await text(lo.page)));
  await hi.ctx.close();
  await lo.ctx.close();

  // 3. Before the event: saved for after it, with the same tap.
  const saved = await open("summary-saved");
  const mSaved = await measurements(saved.page);
  check("before the event: the numbers are saved for after it, and can be reviewed now", none(mSaved) && /saved for after your talk/.test(await text(saved.page)) && mSaved.buttons.includes("Review them now"), JSON.stringify(mSaved.buttons));
  await saved.ctx.close();

  // 4. Settings: someone who wants the numbers right away gets them.
  const shown = await open("summary", { hideScore: false });
  const mShown = await measurements(shown.page);
  check("with the setting off, the numbers show right away", mShown.score && mShown.chart && mShown.marks && !mShown.buttons.some((b) => /Review/.test(b)), JSON.stringify(mShown));
  await shown.ctx.close();

  // 5. The microphone is mentioned only on evidence.
  const few = await open("summary-unmeasured");
  const fewText = await text(few.page);
  check("fewer than three measured answers: no score, and the microphone isn't blamed", /needs three measured answers after your opening/.test(fewText) && !/microphone/i.test(fewText), fewText.slice(0, 300));
  await few.ctx.close();
  const unheard = await open("summary-unheard");
  const unheardText = await text(unheard.page);
  await unheard.page.screenshot({ path: join(out, "end-unheard.png"), fullPage: true });
  check("next to nothing heard all session: the microphone is mentioned", /Almost nothing reached the app from your microphone/.test(unheardText));
  await unheard.ctx.close();
  const early = await open("summary-unscored");
  const earlyText = await text(early.page);
  check("ended early: no verdict and no talk of a missing score up front", /You stopped early, and you've been talking out loud all the same/.test(earlyText) && !/no score|microphone/i.test(earlyText), earlyText.slice(0, 300));
  await early.ctx.close();

  // 6. Lock in only: the points are reminders; which were heard waits like any measurement.
  const lock = await open("summary-lockin-only");
  const mLock = await measurements(lock.page);
  check("Lock in only: the points are shown plainly, with the check behind the tap", mLock.points.length > 0 && !mLock.marks && mLock.buttons.includes("Review this warm-up"), JSON.stringify(mLock));
  await lock.ctx.close();

  // 7. Home quotes no score by default.
  {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await ctx.newPage();
    await page.goto(`${base}/?voice=mock`, { waitUntil: "load" });
    await page.waitForTimeout(1200);
    const home = await page.evaluate(() => document.body.innerText);
    check("Home promises no score and quotes none", !/Warm-up score|best .*so far/i.test(home) && /Nothing here is graded/.test(home), home.match(/[^.\n]*(score|graded)[^.\n]*\./gi)?.join(" | ") ?? "");
    await ctx.close();
  }
} finally {
  await browser.close();
  server.kill();
}
writeFileSync(join(out, "results.json"), JSON.stringify(results, null, 2));
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
