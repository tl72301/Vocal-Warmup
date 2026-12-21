// A microphone that can't be used: the person is told what to do in plain words,
// nothing of the attempt is left running, Back leads home, and Retry microphone
// is a fresh attempt that works once the browser allows it. The browser's own
// permission prompt can't be shown headless, so its answer is played by name.
//
// Then a warm-up a phone call interrupts: the device stops the audio, the screen
// offers Enable sound, the warm-up carries on by itself once the call is over,
// and when it ends the microphone is free for whatever comes next.
//
//   npm run build && node tests/e2e/build-conversation-mic.mjs && node tests/e2e/mic.mjs
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(import.meta.url)("playwright");
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const out = join(root, "test-results/mic");
mkdirSync(out, { recursive: true });

const port = 3300 + Math.floor(Math.random() * 300);
const base = `http://localhost:${port}`;
const server = spawn("npx", ["next", "start", "-p", String(port)], { cwd: root, stdio: "ignore", detached: true, env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1" } });
for (let i = 0; i < 100; i++) {
  try { if ((await fetch(base)).ok) break; } catch {}
  await new Promise((r) => setTimeout(r, 200));
}

let bad = 0;
const check = (ok, what, detail = "") => {
  if (!ok) bad++;
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${detail ? `  (${detail})` : ""}`);
};

// Headless Chromium has no permission prompt of its own (without the switch below every request
// fails as "not supported"), so the browser's answer is played here: the page's request is
// refused with the error a real browser gives, by name, and let through when `__micSays` is empty.
const browser = await chromium.launch({ args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--autoplay-policy=no-user-gesture-required"] });

/** Every microphone stream the page was given, so a test can see whether one is still live. */
const WATCH_MIC = () => {
  const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  window.__mics = [];
  window.__micSays = "";
  navigator.mediaDevices.getUserMedia = async (c) => {
    // The message is in the browser's language: only the name may be relied on.
    if (window.__micSays) throw new DOMException("Autorisation refusée", window.__micSays);
    const stream = await real(c);
    window.__mics.push(stream);
    return stream;
  };
};
const mics = (page) => page.evaluate(() => ({
  given: window.__mics.length,
  live: window.__mics.flatMap((m) => m.getTracks()).filter((t) => t.readyState === "live").length,
}));
const text = (page) => page.evaluate(() => document.body.innerText);
const button = (page, name) => page.getByRole("button", { name });

/** At the mic check with a working microphone: the button to go on is there, Retry isn't. */
const atMicCheck = async (page) => (await page.getByRole("button", { name: /I'm ready|Getting ready/ }).count()) === 1 && (await button(page, "Retry microphone").count()) === 0;

async function open(says) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  await ctx.addInitScript(WATCH_MIC);
  const page = await ctx.newPage();
  const answer = (name) => page.evaluate((n) => { window.__micSays = n; }, name);
  await page.goto(`${base}/?voice=mock`, { waitUntil: "load" });
  await page.waitForTimeout(700);
  await answer(says);
  return { ctx, page, answer };
}

try {
  // ---- The browser says no.
  {
    const { ctx, page, answer } = await open("NotAllowedError");
    await button(page, "Start my warm-up").click();
    await button(page, "Retry microphone").waitFor({ timeout: 8000 }).catch(() => {});
    let t = await text(page);
    check(/microphone is blocked for this site/i.test(t), "a refused microphone is named as blocked, with where to allow it", t.split("\n").find((l) => /microphone/i.test(l)) ?? "no line about the microphone");
    check((await button(page, "Retry microphone").count()) === 1 && (await button(page, "Back").count()) === 1, "Retry microphone and Back are both offered");
    check(!/score|slow|quiet|speak up/i.test(t), "nothing about them or their voice is blamed");
    let m = await mics(page);
    check(m.live === 0, "no microphone is held after a refusal", JSON.stringify(m));
    await page.screenshot({ path: join(out, "mic-blocked.png") });

    // Retry while it is still blocked: the same plain message, not a dead screen.
    await button(page, "Retry microphone").click();
    await page.waitForTimeout(1500);
    t = await text(page);
    check(/microphone is blocked/i.test(t) && (await button(page, "Retry microphone").count()) === 1, "Retry while still blocked says so again and can be tried again");

    // Back leads home, ready to start.
    await button(page, "Back").click();
    await page.waitForTimeout(600);
    check((await button(page, "Start my warm-up").count()) === 1 && !(await button(page, "Start my warm-up").isDisabled()), "Back leads home with Start ready");

    // Allowed now: Retry microphone is a fresh attempt that reaches the mic check.
    await button(page, "Start my warm-up").click();
    await button(page, "Retry microphone").waitFor({ timeout: 8000 }).catch(() => {});
    await answer("");
    await button(page, "Retry microphone").click();
    await page.getByRole("button", { name: /I'm ready|Getting ready/ }).waitFor({ timeout: 10000 }).catch(() => {});
    await page.waitForTimeout(1200);
    t = await text(page);
    m = await mics(page);
    check((await atMicCheck(page)) && !/microphone is blocked/i.test(t), "once allowed, Retry microphone reaches the mic check");
    check(m.given === 1 && m.live >= 1, "exactly one microphone is in use at the mic check", JSON.stringify(m));
    await page.screenshot({ path: join(out, "mic-allowed.png") });

    // Leaving the mic check lets the microphone go.
    await button(page, "Back").click();
    await page.waitForTimeout(1000);
    m = await mics(page);
    check(m.live === 0, "Back from the mic check lets the microphone go", JSON.stringify(m));
    check((await button(page, "Start my warm-up").count()) === 1, "and leads home");
    await ctx.close();
  }

  // ---- No microphone at all.
  {
    const { ctx, page, answer } = await open("NotFoundError");
    await button(page, "Start my warm-up").click();
    await button(page, "Retry microphone").waitFor({ timeout: 8000 }).catch(() => {});
    const t = await text(page);
    check(/no microphone was found/i.test(t), "a missing microphone is named as missing, with what to do");
    await page.screenshot({ path: join(out, "mic-missing.png") });
    // Plugged in: the same tap works.
    await answer("");
    await button(page, "Retry microphone").click();
    await page.getByRole("button", { name: /I'm ready|Getting ready/ }).waitFor({ timeout: 10000 }).catch(() => {});
    await page.waitForTimeout(800);
    let m = await mics(page);
    check((await atMicCheck(page)) && m.live >= 1, "with one plugged in, Retry microphone reaches the mic check", JSON.stringify(m));
    await button(page, "Back").click();
    await page.waitForTimeout(800);
    m = await mics(page);
    check(m.given === 1 && m.live === 0, "and Back lets it go", JSON.stringify(m));
    await ctx.close();
  }

  // ---- A call takes the audio away in the middle of a warm-up, then gives it back.
  {
    const speech = join(root, "tests/timing/fixtures/build/conversation-mic.wav");
    check(existsSync(speech), "the recorded speaker is there (node tests/e2e/build-conversation-mic.mjs)");
    const talking = await chromium.launch({ args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${speech}`, "--autoplay-policy=no-user-gesture-required"] });
    try {
      const ctx = await talking.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
      await ctx.addInitScript(WATCH_MIC);
      // Every audio engine the page starts, and a switch that stops them the way a device does
      // during a call: suspended, and refusing to start again until the call is over.
      await ctx.addInitScript(() => {
        const Real = window.AudioContext;
        window.__audio = [];
        window.AudioContext = class extends Real {
          constructor(...a) {
            super(...a);
            window.__audio.push(this);
          }
        };
        window.__call = (on) => {
          for (const c of window.__audio) {
            if (c.state === "closed") continue;
            if (on) {
              c.__resume ??= c.resume.bind(c);
              c.resume = () => Promise.reject(new DOMException("The device is using the audio", "InvalidStateError"));
              void c.suspend();
            } else if (c.__resume) c.resume = c.__resume;
          }
        };
      });
      const page = await ctx.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      const engines = () => page.evaluate(() => window.__audio.map((c) => c.state));
      await page.goto(`${base}/?voice=mock`, { waitUntil: "load" });
      await page.waitForTimeout(700);
      await button(page, "Start my warm-up").click();
      await page.waitForFunction(() => [...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "I'm ready" && !b.disabled), null, { timeout: 40000 });
      await button(page, "I'm ready").click();
      await page.waitForSelector('[aria-label="Rounds"]', { timeout: 15000 });
      await page.waitForTimeout(4000);

      await page.evaluate(() => window.__call(true));
      const offered = await button(page, "Enable sound").waitFor({ timeout: 6000 }).then(() => true, () => false);
      check(offered, "the audio stops: Enable sound is offered within a few seconds", (await engines()).join(","));
      check(/Nothing counts until you can hear it/i.test(await text(page)), "and the screen says nothing counts meanwhile");
      await page.screenshot({ path: join(out, "call-interrupts.png") });
      // A tap while the call is still on can't help yet, and must not break anything.
      await button(page, "Enable sound").click();
      await page.waitForTimeout(1200);
      check((await button(page, "Enable sound").count()) === 1 && errors.length === 0, "a tap during the call leaves the offer up, with no error", errors.join(" | "));

      await page.evaluate(() => window.__call(false));
      const gone = await button(page, "Enable sound").waitFor({ state: "detached", timeout: 8000 }).then(() => true, () => false);
      const states = await engines();
      check(gone, "the call ends: the warm-up carries on without a tap", states.join(","));
      check(states.filter((x) => x === "running").length >= 2, "the session's audio and the partner's are running again", states.join(","));
      check((await page.locator('[aria-label="Rounds"]').count()) === 1 && (await button(page, "Pause").count()) === 1, "the warm-up is still in its round, with its controls");
      // The chime has an audio engine of its own, which nothing else wakes: the next ring does.
      await button(page, "Skip round").click();
      await page.waitForTimeout(1200);
      const rung = await engines();
      check(rung.every((x) => x === "running" || x === "closed"), "the next round's chime wakes its own audio too", rung.join(","));

      // Leaving for the real thing: once the warm-up is over the microphone is free.
      await page.waitForTimeout(2500);
      await button(page, "End").click();
      await page.waitForFunction(() => !!window.__vocalWarmupResults, null, { timeout: 40000 });
      // The audio is let go a moment after the closing line, so a recorded line isn't cut off.
      await page.waitForTimeout(4000);
      const m = await mics(page);
      const after = await engines();
      check(m.given === 1 && m.live === 0, "after the warm-up no microphone is held: another call can have it", JSON.stringify(m));
      check(after.filter((x) => x !== "closed").length <= 1, "the audio engines are shut down (the chime's own may stay for the next warm-up)", after.join(","));
      check(errors.length === 0, "no page errors", errors.join(" | "));
      await page.screenshot({ path: join(out, "after-the-call.png") });
      await ctx.close();
    } finally {
      await talking.close();
    }
  }
} finally {
  await browser.close();
  try { process.kill(-server.pid); } catch { server.kill(); }
}
console.log(bad ? `\n${bad} check(s) failed` : "\nall microphone checks passed");
process.exit(bad ? 1 : 0);
