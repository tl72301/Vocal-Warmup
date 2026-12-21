// Regression checks in the browser against a production build. No OpenAI calls:
// every paid route is answered inside the browser (Playwright routes), and the
// partner is the test voice or budget mode with stubbed replies. The microphone
// is the recorded conversation.
//
//   npm run build && node tests/e2e/build-conversation-mic.mjs && node tests/e2e/regressions.mjs
//   ONLY=expired,demo,material,toolate,saved  (default: all; "saved" is a ~6 minute real-time warm-up)
//   SHOTS=dir  (where screenshots go; default test-results/screenshots, files named regression-*.png)
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(import.meta.url)("playwright");
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const mic = join(root, "tests/timing/fixtures/build/conversation-mic.wav");
if (!existsSync(mic)) throw new Error("run: node tests/e2e/build-conversation-mic.mjs");
const shots = resolve(root, process.env.SHOTS ?? "test-results/screenshots");
mkdirSync(shots, { recursive: true });
const only = (process.env.ONLY ?? "expired,demo,material,toolate,deleted,saved").split(",");

const results = [];
let ok = true;
const check = (label, pass, extra = "") => {
  ok &&= !!pass;
  results.push({ label, pass: !!pass, extra });
  console.log(`${pass ? "ok  " : "FAIL"} ${label}${extra ? ` (${extra})` : ""}`);
};

async function startServer(env = {}) {
  const port = 3300 + Math.floor(Math.random() * 600);
  const base = `http://localhost:${port}`;
  const proc = spawn("npx", ["next", "start", "-p", String(port)], {
    cwd: root,
    stdio: "ignore",
    env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1", OPENAI_API_KEY: "sk-not-used", ...env },
  });
  for (let i = 0; i < 150; i++) {
    try {
      if ((await fetch(base)).ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  return { base, stop: () => proc.kill() };
}

/** One second of speech-shaped noise as a WAV: budget mode's partner "speaks" this. */
function speechWav(sec = 1.2, rate = 24000) {
  const n = Math.floor(sec * rate);
  const buf = Buffer.alloc(44 + n * 2);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write("WAVEfmt ", 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(n * 2, 40);
  let seed = 7;
  for (let i = 0; i < n; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    const env = 0.5 + 0.5 * Math.sin((2 * Math.PI * 4 * i) / rate);
    const v = ((seed / 0x7fffffff) * 2 - 1) * 0.35 * env;
    buf.writeInt16LE(Math.round(v * 32767), 44 + i * 2);
  }
  return buf;
}

async function newPage(browser, base, { checkDelayMs = 0, skewMs = 0, settings = null } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  await ctx.grantPermissions(["microphone"], { origin: base });
  // A clock the test can move: Date.now() plus window.__skew (the app plans with Date.now()).
  await ctx.addInitScript(
    ([skew, s]) => {
      const real = Date.now.bind(Date);
      window.__skew = skew;
      Date.now = () => real() + window.__skew;
      if (s) localStorage.setItem("on-deck:settings", JSON.stringify(s));
    },
    [skewMs, settings],
  );
  const calls = { check: [], transcribe: 0, turn: 0, speak: 0 };
  const wav = speechWav();
  await ctx.route("**/api/transcribe", (r) => {
    calls.transcribe++;
    return r.fulfill({ json: { text: "Apples, bananas, cherries, grapes. And I think the plan ships on time because the team is ready." } });
  });
  await ctx.route("**/api/turn", (r) => {
    calls.turn++;
    return r.fulfill({ json: { text: "Thanks. What would you say next?" } });
  });
  await ctx.route("**/api/speak", (r) => {
    calls.speak++;
    return r.fulfill({ status: 200, contentType: "audio/wav", body: wav });
  });
  await ctx.route("**/api/check", async (r) => {
    const body = JSON.parse(r.request().postData() ?? "{}");
    calls.check.push({ kind: body.kind, at: Date.now() });
    if (body.kind === "points") {
      if (checkDelayMs) await new Promise((res) => setTimeout(res, checkDelayMs));
      return r.fulfill({ json: { results: body.points.map((point) => ({ point, said: true })) } }).catch(() => undefined);
    }
    if (body.kind === "segment") return r.fulfill({ json: { items: [body.chunk] } });
    return r.fulfill({ json: { results: (body.items ?? []).map((item) => ({ item, valid: true })) } });
  });
  await ctx.route("**/api/plan", (r) => r.fulfill({ status: 503, json: { error: "not in this test" } }));
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  return { ctx, page, calls, errors };
}

const sessionsInDb = (page) =>
  page.evaluate(
    () =>
      new Promise((res) => {
        const req = indexedDB.open("on-deck");
        req.onerror = () => res(-1);
        req.onsuccess = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains("sessions")) return res(0);
          const c = db.transaction("sessions").objectStore("sessions").getAll();
          c.onsuccess = () => res(c.result.map((s) => ({ id: s.id, warmup: s.scorecard?.warmup ?? null, keyPoints: s.keyPoints ?? null, eventStartsAtMs: s.eventStartsAtMs })));
          c.onerror = () => res(-1);
        };
      }),
  );

const text = (page) => page.evaluate(() => document.body.innerText);
/** The start time Home holds for this visit (epoch ms, on the page's real clock). */
const eventAt = (page) => page.evaluate(() => JSON.parse(sessionStorage.getItem("on-deck:setup:visit") ?? "{}").eventAt ?? null);
/** Move the page's clock so the start time is `aheadMs` away (negative: already passed). */
const setAhead = (page, at, aheadMs) => page.evaluate(([at, ahead]) => (window.__skew = 0, window.__skew = at - ahead - Date.now()), [at, aheadMs]);

async function micCheckAndGo(page) {
  await page.getByRole("button", { name: "I'm ready" }).waitFor({ timeout: 30000 });
  for (let i = 0; i < 60 && (await page.getByRole("button", { name: "I'm ready" }).isDisabled()); i++) await page.waitForTimeout(500);
}

const browser = await chromium.launch({
  args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${mic}`, "--autoplay-policy=no-user-gesture-required"],
});
const server = await startServer();
const out = {};
try {
  // 1a. A start time that has passed: Home must not start an untimed warm-up behind the user's back.
  if (only.includes("expired")) {
    const { page, ctx } = await newPage(browser, server.base);
    await page.goto(`${server.base}/?voice=mock`, { waitUntil: "load" });
    await page.waitForTimeout(800);
    await page.getByRole("button", { name: "In 15 min" }).click();
    await page.waitForTimeout(300);
    const at = await eventAt(page);
    await setAhead(page, at, -60_000);
    await page.waitForTimeout(5600);
    const t = await text(page);
    const start = page.getByRole("button", { name: "Start my warm-up" });
    const startEnabled = (await start.count()) > 0 && !(await start.isDisabled());
    const untimed = page.getByRole("button", { name: /without a set time/i });
    out.expired = { passedNote: /already passed/i.test(t), startEnabled, untimedOffered: (await untimed.count()) > 0 };
    await page.screenshot({ path: join(shots, "regression-expired-time.png"), fullPage: true });
    check("a passed start time: plain 'Start my warm-up' is not offered", !startEnabled, JSON.stringify(out.expired));
    check("a passed start time: an explicitly untimed start is offered", out.expired.untimedOffered);
    // The boundary at click time: the time passes between the last screen update and the click.
    await setAhead(page, at, 10 * 60_000);
    await page.waitForTimeout(5600);
    const enabledAgain = !(await page.getByRole("button", { name: "Start my warm-up" }).isDisabled());
    // Passed 5 s ago, and the screen hasn't caught up yet.
    await setAhead(page, at, -5_000);
    await page.getByRole("button", { name: "Start my warm-up" }).click();
    await page.waitForTimeout(3000);
    // It stays on Home and now offers the explicitly untimed start instead.
    const stillHome = (await page.getByRole("button", { name: "I'm ready" }).count()) === 0 && (await page.getByRole("button", { name: /without a set time/ }).count()) > 0;
    await page.screenshot({ path: join(shots, "regression-expired-at-click.png"), fullPage: true });
    check("the time passing just before the click doesn't start an untimed warm-up", enabledAgain && stillHome, `enabledBefore=${enabledAgain} stayedHome=${stillHome}`);
    await ctx.close();
  }

  // 1b. The event passes during the mic check: no "On time" success for a session that never ran.
  if (only.includes("toolate")) {
    const { page, ctx } = await newPage(browser, server.base);
    await page.goto(`${server.base}/?voice=mock`, { waitUntil: "load" });
    await page.waitForTimeout(800);
    await page.getByRole("button", { name: "In 15 min" }).click();
    await page.waitForTimeout(300);
    await page.getByRole("button", { name: "Start my warm-up" }).click();
    await micCheckAndGo(page);
    // The mic check takes long enough for the start time to come within a minute.
    await setAhead(page, await eventAt(page), 60_000);
    await page.getByRole("button", { name: "I'm ready" }).click();
    await page.getByRole("main", { name: "Scorecard" }).waitFor({ timeout: 30000 });
    await page.waitForTimeout(600);
    const t = await text(page);
    out.toolate = { header: t.split("\n").find((l) => /On time|Ended early|Too close|Wrapped/.test(l)) ?? null, saved: await sessionsInDb(page) };
    await page.screenshot({ path: join(shots, "regression-too-late-scorecard.png"), fullPage: true });
    check("a session that never ran doesn't say 'On time'", !/On time/.test(t), JSON.stringify(out.toolate.header));
    check("it says it was too close to start", /too close/i.test(t));
    await ctx.close();
  }

  // 3. A short note in "Something else": it stays on the device and picks a built-in set; say so plainly.
  if (only.includes("material")) {
    const { page, ctx, calls } = await newPage(browser, server.base);
    await page.goto(`${server.base}/?voice=mock`, { waitUntil: "load" });
    await page.waitForTimeout(800);
    await page.getByRole("radio", { name: "Something else" }).click();
    const box = page.locator("textarea").first();
    const say = async (v) => {
      await box.fill(v);
      await page.waitForTimeout(400);
      return text(page);
    };
    const blank = await say("");
    const short = await say("Asking my boss for a raise");
    await page.screenshot({ path: join(shots, "regression-short-material.png"), fullPage: true });
    const exact = await say("Asking my boss for a raise next Tuesday!".slice(0, 40));
    out.material = {
      blank: /general questions/i.test(blank) && !/A few more words/i.test(blank),
      short: /A short note stays on this device/i.test(short) && /built-in conversation questions/i.test(short) && /told only that it's a conversation that matters to them/i.test(short) && /more characters/i.test(short),
      atMinimum: !/A few more words/i.test(exact),
      planCalls: calls.check.length,
    };
    check("blank material: general questions, no nag", out.material.blank);
    check("a 26-character note: stays on the device, and the screen says which built-in questions it picks and what the partner is told", out.material.short);
    check("exactly 40 characters counts as material", out.material.atMinimum);
    await ctx.close();
  }

  // 7. Deleted while the key-point check is still out: the late answer must not bring it back.
  // A Lock-in-only session (start time just over five minutes away) in budget mode, so Lock in has words.
  if (only.includes("deleted")) {
    const { page, ctx, calls } = await newPage(browser, server.base, { checkDelayMs: 10_000 });
    await page.goto(`${server.base}/?voice=budget`, { waitUntil: "load" });
    await page.waitForTimeout(800);
    await page.getByRole("radio", { name: "Something else" }).click();
    await page.getByRole("button", { name: "In 15 min" }).click();
    await page.getByRole("textbox", { name: "Key point 1" }).fill("The plan ships on time");
    await page.waitForTimeout(300);
    // 3 minutes before the event are kept free; this leaves about 90 s of Lock in after the mic check.
    await setAhead(page, await eventAt(page), (180 + 23 + 100) * 1000);
    await page.waitForTimeout(5600);
    await page.getByRole("button", { name: "Start my warm-up" }).click();
    await micCheckAndGo(page);
    await page.getByRole("button", { name: "I'm ready" }).click();
    await page.getByRole("main", { name: "Scorecard" }).waitFor({ timeout: 4 * 60_000 });
    const atCard = await sessionsInDb(page);
    const asked = calls.check.some((c) => c.kind === "points");
    // Delete everything, as Settings does, while the check is still out.
    await page.evaluate(
      () =>
        new Promise((res) => {
          const req = indexedDB.open("on-deck");
          req.onsuccess = () => {
            const tx = req.result.transaction("sessions", "readwrite");
            tx.objectStore("sessions").clear();
            tx.oncomplete = () => res(true);
          };
        }),
    );
    await page.waitForTimeout(12_000);
    const after = await sessionsInDb(page);
    out.deleted = { atScorecard: atCard, keyPointCheckAsked: asked, afterLateAnswer: after };
    check("Lock in only: saved by the time the scorecard shows", Array.isArray(atCard) && atCard.length === 1, JSON.stringify(atCard));
    check("a late key-point answer doesn't bring back a deleted session", asked && Array.isArray(after) && after.length === 0, JSON.stringify(out.deleted));
    await ctx.close();
  }

  // 5 + 7. A full five-minute warm-up in budget mode (stubbed replies), start time in 15 minutes,
  // key points, and a key-point check that answers 10 s late.
  if (only.includes("saved")) {
    const { page, ctx, calls, errors } = await newPage(browser, server.base, { checkDelayMs: 10_000 });
    await page.goto(`${server.base}/?voice=budget`, { waitUntil: "load" });
    await page.waitForTimeout(800);
    await page.getByRole("radio", { name: "Something else" }).click();
    await page.getByRole("radio", { name: "5 minutes", exact: true }).click();
    await page.getByRole("button", { name: "In 15 min" }).click();
    await page.getByRole("textbox", { name: "Key point 1" }).fill("The plan ships on time");
    await page.getByRole("textbox", { name: "Key point 2" }).fill("The team is ready");
    await page.waitForTimeout(300);
    await page.getByRole("button", { name: "Start my warm-up" }).click();
    await micCheckAndGo(page);
    await page.getByRole("button", { name: "I'm ready" }).click();
    await page.getByRole("main", { name: "Scorecard" }).waitFor({ timeout: 8 * 60_000 });
    const atCard = await sessionsInDb(page);
    const card = await text(page);
    const result = await page.evaluate(() => window.__vocalWarmupResults);
    out.saved = {
      atScorecard: atCard,
      hiddenOnCard: /saved for after/i.test(card),
      warmup: result?.scorecard?.warmup ?? null,
      // Nothing measured is on the card before a review: no score, no marks on their points; the points themselves are.
      leaks: /Warm-up score|Not heard this time|\bHeard\b|Your opening ran/.test(card),
      pointsShown: /The plan ships on time/.test(card) && /The team is ready/.test(card),
    };
    await page.screenshot({ path: join(shots, "regression-scorecard-saved.png"), fullPage: true });
    check("before a review the card shows no score and no marks on the points; the points are in sight", !out.saved.leaks && out.saved.pointsShown, `warmup=${out.saved.warmup}`);
    check("the session is on the device as soon as the scorecard shows", Array.isArray(atCard) && atCard.length === 1, JSON.stringify(atCard));
    check("the card keeps the numbers for after the event (start time set, setting on by default)", out.saved.hiddenOnCard);
    // Straight to History, as a user would.
    await page.getByRole("link", { name: "History" }).click();
    await page.waitForTimeout(1500);
    const hist = await text(page);
    await page.screenshot({ path: join(shots, "regression-history-after-session.png"), fullPage: true });
    const w = out.saved.warmup;
    const flat = (t) => t.replace(/\n/g, " ");
    out.saved.historyListsSession = /\d+ min · /.test(hist);
    out.saved.historyShowsScore = w !== null && new RegExp(`\\b${w}\\s*score`).test(flat(hist));
    check("History lists the session straight away", out.saved.historyListsSession);
    check("History doesn't show the hidden score", w === null || !out.saved.historyShowsScore, `warmup=${w}`);
    // The late key-point answer lands on the same record.
    await page.waitForTimeout(11_000);
    const later = await sessionsInDb(page);
    out.saved.later = later;
    // History again, now that the record has its ticks: still no score, and no best that gives it away.
    await page.reload({ waitUntil: "load" });
    await page.waitForTimeout(1500);
    const hist2 = await text(page);
    await page.screenshot({ path: join(shots, "regression-history-saved-score.png"), fullPage: true });
    out.saved.historyLater = { listed: /\d+ min · /.test(hist2), showsScore: w !== null && new RegExp(`\\b${w}\\s*score`).test(flat(hist2)), saysSaved: /saved for after/i.test(hist2) };
    check("History later: the session is listed, its score saved for later, with 'Show it now'", out.saved.historyLater.listed && !out.saved.historyLater.showsScore && out.saved.historyLater.saysSaved, JSON.stringify(out.saved.historyLater));
    const bestBlock = flat(hist2).match(/(\S+)\s*Best Warm-up score/);
    check("History's best doesn't give it away", w === null || !bestBlock || bestBlock[1] !== String(w), bestBlock?.[1] ?? "");
    // Home's best line must not give the hidden score away either.
    await page.goto(`${server.base}/?voice=budget`, { waitUntil: "load" });
    await page.waitForTimeout(1500);
    const home = await text(page);
    out.saved.homeBest = home.split("\n").find((l) => /best/i.test(l)) ?? null;
    check("Home's best line doesn't show the hidden score", w === null || !new RegExp(`so far: ${w}\\b`).test(home), JSON.stringify(out.saved.homeBest));
    // "Show it now" in History shows it, and keeps it shown (Home's best may use it from then on).
    await page.goto(`${server.base}/history`, { waitUntil: "load" });
    await page.waitForTimeout(1500);
    const show = page.getByRole("button", { name: "Show it now" });
    if ((await show.count()) > 0) {
      await show.first().click();
      await page.waitForTimeout(800);
      out.saved.afterShow = new RegExp(`\\b${w}\\s*score`).test(flat(await text(page)));
      await page.reload({ waitUntil: "load" });
      await page.waitForTimeout(1500);
      out.saved.afterShowReload = new RegExp(`\\b${w}\\s*score`).test(flat(await text(page)));
      check("'Show it now' in History shows the score, and it stays shown", out.saved.afterShow && out.saved.afterShowReload);
    } else check("History offers 'Show it now'", false);
    out.saved.calls = { ...calls, check: calls.check.map((c) => c.kind) };
    out.saved.errors = errors;
    // A deleted session isn't brought back by a late check: delete, then wait for nothing to reappear.
    await ctx.close();
  }
} catch (e) {
  ok = false;
  console.log(`FAIL ${String(e).slice(0, 400)}`);
} finally {
  server.stop();
}

// 2. The hosted demo previews the session it starts.
if (only.includes("demo")) {
  const demo = await startServer({ VOCAL_WARMUP_DEMO: "1" });
  try {
    const { page, ctx } = await newPage(browser, demo.base);
    await page.goto(`${demo.base}/?voice=mock`, { waitUntil: "load" });
    await page.waitForTimeout(1500);
    const rounds = await page.evaluate(() =>
      [...document.querySelectorAll('[aria-label="Rounds"] li span')].map((x) => x.textContent.trim()).filter((x) => /^\d+:\d\d$/.test(x)),
    );
    const sec = rounds.reduce((a, r) => a + Number(r.split(":")[0]) * 60 + Number(r.split(":")[1]), 0);
    const heading = await page.evaluate(() => [...document.querySelectorAll("h2")].map((h) => h.textContent.trim()).find((t) => /warm-up$/.test(t)));
    out.demo = { heading, rounds, totalSec: sec };
    await page.screenshot({ path: join(shots, "regression-demo-home.png"), fullPage: true });
    check("demo Home: the rounds add up to the five minutes it says and starts", /5-minute/.test(heading ?? "") && sec === 300, JSON.stringify(out.demo));
    await ctx.close();
  } finally {
    demo.stop();
  }
}

await browser.close();
mkdirSync(join(root, "test-results"), { recursive: true });
writeFileSync(join(root, "test-results/regressions.json"), JSON.stringify({ pass: ok, results, out }, null, 2));
console.log(JSON.stringify(out, null, 1).slice(0, 3000));
console.log(ok ? "\nRegression checks pass." : "\nRegression checks FAILED.");
process.exit(ok ? 0 : 1);
