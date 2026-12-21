// The look a person can pick in Settings: colours, the edge, the chime.
// Checks that a choice takes effect at once, is there before the page's own code
// runs on the next visit, reaches the session screen, and goes away with
// "Delete my data"; and that none of it stands between a person and Start.
//
//   npm run build && node tests/e2e/look.mjs
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(import.meta.url)("playwright");
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const out = join(root, "test-results/look");
mkdirSync(out, { recursive: true });

const port = 3300 + Math.floor(Math.random() * 300);
const base = `http://localhost:${port}`;
const server = spawn("npx", ["next", "start", "-p", String(port)], { cwd: root, stdio: "ignore", env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1", VOCAL_WARMUP_DEV: "1" } });
for (let i = 0; i < 100; i++) {
  try { if ((await fetch(base)).ok) break; } catch {}
  await new Promise((r) => setTimeout(r, 200));
}

let bad = 0;
const check = (ok, what, detail = "") => {
  if (!ok) bad++;
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${detail ? `  (${detail})` : ""}`);
};

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();
const look = (p = page) => p.evaluate(() => ({
  palette: document.documentElement.getAttribute("data-palette"),
  partner: getComputedStyle(document.documentElement).getPropertyValue("--partner").trim(),
  background: getComputedStyle(document.body).backgroundColor,
  theme: document.querySelector('meta[name="theme-color"]')?.content,
  saved: JSON.parse(localStorage.getItem("on-deck:settings") ?? "{}"),
}));
// The edges are the only drawings in a 390 x 28 box; the number of points tells the styles apart.
const EDGE = 'svg[viewBox="0 0 390 28"] path';
const edgePoints = (p = page) => p.evaluate((sel) => [...document.querySelectorAll(sel)].map((x) => (x.getAttribute("d") ?? "").split("L").length), EDGE);

try {
  // ---- A first visit: nothing chosen, nothing asked.
  await page.goto(base + "/?voice=mock", { waitUntil: "load" });
  await page.waitForTimeout(600);
  let l = await look();
  check(l.palette === null && l.partner === "#5a2cff", "a first visit is violet and peach", `${l.partner}`);
  const home = await page.evaluate(() => document.body.innerText);
  check(!/colour|palette|theme|your look/i.test(home), "Home asks nothing about the look: Start is as close as before");
  check(await page.getByRole("button", { name: /start/i }).first().isVisible(), "Start is on the first screen");

  // ---- Settings: one section, a handful of choices.
  await page.goto(base + "/settings", { waitUntil: "load" });
  await page.waitForTimeout(600);
  const counts = await page.evaluate(() => ({
    palettes: document.querySelectorAll('input[name="palette"]').length,
    edges: document.querySelectorAll('input[name="edge"]').length,
    tones: document.querySelectorAll('input[name="chimeTone"]').length,
    heading: [...document.querySelectorAll("h3")].map((h) => h.textContent),
  }));
  check(counts.palettes === 5 && counts.edges === 3 && counts.tones === 3, "five colour pairs, three edges, three chimes", JSON.stringify(counts));
  check(counts.heading.includes("Your look"), "they sit together under one heading");
  const names = await page.evaluate(() => [...document.querySelectorAll('input[name="palette"]')].map((i) => i.getAttribute("aria-label")));
  check(names.every((n) => n && n.length > 3), "every colour pair has a name for a screen reader", names.join(" | "));

  // ---- Pick a palette: the whole page changes at once, and so does the browser's bar.
  await page.getByRole("radio", { name: "Berry and mint" }).check({ force: true });
  await page.waitForTimeout(300);
  l = await look();
  check(l.palette === "berry" && l.partner === "#a81255", "picking Berry recolours the page at once", `${l.palette} ${l.partner}`);
  check(l.theme === "#a81255", "the browser's own bar follows", `${l.theme}`);
  check(l.saved.palette === "berry", "the choice is saved on the device");
  const marked = await page.evaluate(() => {
    const on = document.querySelector('input[name="palette"]:checked').closest("label");
    return { check: getComputedStyle(on.querySelector("svg")).display !== "none", others: [...document.querySelectorAll('input[name="palette"]:not(:checked)')].every((i) => getComputedStyle(i.closest("label").querySelector("svg")).display === "none") };
  });
  check(marked.check && marked.others, "the chosen pair carries a check mark, not colour alone");
  await page.screenshot({ path: join(out, "settings-berry.png") });

  // ---- The edge: the preview shows the chosen style.
  const ripple = await edgePoints();
  await page.getByRole("radio", { name: "Stitch" }).check({ force: true });
  await page.waitForTimeout(400);
  const stitch = await edgePoints();
  check(stitch.length === 2 && stitch.every((n, i) => n > ripple[i] * 2), "picking Stitch redraws the preview's edges as stitches", `${ripple} -> ${stitch}`);
  const moving = await page.evaluate(async (sel) => {
    const d = () => [...document.querySelectorAll(sel)].map((x) => x.getAttribute("d")).join("|");
    const a = d();
    await new Promise((r) => setTimeout(r, 700));
    return a !== d();
  }, EDGE);
  check(moving, "the preview moves: two voices taking turns");

  // ---- The chime: a tone is a tap; switching the chime off puts the tones away.
  await page.getByRole("radio", { name: "Wood" }).check({ force: true });
  await page.waitForTimeout(200);
  l = await look();
  check(l.saved.chimeTone === "wood" && l.saved.edge === "stitch", "edge and chime are saved too", JSON.stringify(l.saved));
  await page.getByRole("switch", { name: /Round chime/ }).uncheck({ force: true });
  await page.waitForTimeout(200);
  check((await page.locator('input[name="chimeTone"]').count()) === 0, "with the chime off, its sounds aren't offered");
  await page.getByRole("switch", { name: /Round chime/ }).check({ force: true });
  await page.waitForTimeout(200);
  check(await page.getByRole("radio", { name: "Wood" }).isChecked(), "switching it back on keeps the chosen sound");

  // ---- Next visit: the palette is on the page before the app's own code has run.
  {
    const bare = await ctx.newPage();
    await bare.route("**/_next/static/chunks/**", (r) => r.abort());
    await bare.goto(base + "/", { waitUntil: "domcontentloaded" });
    const attr = await bare.evaluate(() => document.documentElement.getAttribute("data-palette"));
    check(attr === "berry", "on the next visit the palette is set before any of the app's code loads", `${attr}`);
    await bare.close();
  }

  // ---- The session screen wears it.
  await page.goto(base + "/dev/screens?s=live-game", { waitUntil: "load" });
  await page.waitForTimeout(2300);
  l = await look();
  const live = await edgePoints();
  check(l.palette === "berry" && live.some((n) => n > 150), "the session screen is in Berry with stitched edges", `${l.palette} ${live}`);
  await page.screenshot({ path: join(out, "live-berry-stitch.png") });

  // ---- Night: the band turns dark and the ink pale.
  await page.goto(base + "/settings", { waitUntil: "load" });
  await page.getByRole("radio", { name: /Night/ }).check({ force: true });
  await page.waitForTimeout(300);
  l = await look();
  const rgb = l.background.match(/\d+/g).map(Number);
  check(l.palette === "night" && rgb.every((v) => v < 60), "Night makes the page dark", `${l.background}`);
  await page.screenshot({ path: join(out, "settings-night.png") });

  // ---- Another tab follows without a reload.
  {
    const other = await ctx.newPage();
    await other.goto(base + "/history", { waitUntil: "load" });
    await other.waitForTimeout(500);
    await page.getByRole("radio", { name: "Clay and sky" }).check({ force: true });
    await other.waitForTimeout(600);
    const o = await look(other);
    check(o.palette === "clay", "another open tab follows the change", `${o.palette}`);
    await other.close();
  }

  // ---- Something unknown in storage is just the default.
  await page.evaluate(() => localStorage.setItem("on-deck:settings", JSON.stringify({ palette: "cobalt", edge: "zigzag", chimeTone: "gong" })));
  await page.reload({ waitUntil: "load" });
  await page.waitForTimeout(500);
  l = await look();
  const chosen = await page.evaluate(() => ["palette", "edge", "chimeTone"].map((n) => document.querySelector(`input[name="${n}"]:checked`)?.closest("label")?.textContent?.trim() || document.querySelector(`input[name="${n}"]:checked`)?.getAttribute("aria-label")));
  check(l.palette === null && l.partner === "#5a2cff", "a saved value the app doesn't know falls back to violet and peach", `${l.palette} ${l.partner}`);
  check(chosen[1] === "Ripple" && chosen[2] === "Bell", "and to Ripple and Bell", chosen.join(" | "));

  // ---- Delete my data puts the look back too.
  await page.getByRole("radio", { name: "Lagoon and sand" }).check({ force: true });
  await page.waitForTimeout(200);
  await page.getByRole("button", { name: "Delete my data" }).click();
  await page.getByRole("button", { name: "Yes, delete everything" }).click();
  await page.waitForTimeout(600);
  l = await look();
  check(l.palette === null && l.partner === "#5a2cff" && l.theme === "#5a2cff", "Delete my data returns the look to the default", `${l.palette} ${l.partner} ${l.theme}`);
} catch (e) {
  bad++;
  console.log("FAIL the run stopped:", e.message.split("\n")[0]);
} finally {
  await browser.close();
  server.kill();
}
console.log(bad ? `\n${bad} problem(s)` : "\nThe look checks pass.");
process.exit(bad ? 1 : 0);
