// The hosted demo's guards, against a real server in demo mode (no OpenAI calls:
// the requests are refused before they would reach it).
//
//   npm run build && node tests/e2e/demo.mjs
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(import.meta.url)("playwright");
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const port = 3300 + Math.floor(Math.random() * 300);
const base = `http://localhost:${port}`;
const server = spawn("npx", ["next", "start", "-p", String(port)], {
  cwd: root,
  stdio: "ignore",
  env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1", VOCAL_WARMUP_DEMO: "1", OPENAI_API_KEY: "sk-not-used", VOCAL_WARMUP_DEMO_LIVE_PER_VISITOR: "2" },
});
for (let i = 0; i < 100; i++) {
  try { if ((await fetch(base)).ok) break; } catch {}
  await new Promise((r) => setTimeout(r, 200));
}
const checks = [];
let ok = true;
const check = (label, pass, extra = "") => { ok &&= !!pass; checks.push({ label, pass: !!pass }); console.log(`${pass ? "ok  " : "FAIL"} ${label}${extra ? ` (${extra})` : ""}`); };
const post = (path, body, ip = "198.51.100.7") => fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json", Origin: base, "x-forwarded-for": ip }, body: JSON.stringify(body) });

try {
  const status = await (await fetch(base + "/api/status")).json();
  check("the server says it is the demo", status.demo === true && status.key === true);
  check("the voice lab is off", (await fetch(base + "/lab")).status === 404 && (await fetch(base + "/lab/timing")).status === 404);
  check("an open-ended lab session is refused", (await post("/api/live", { sdp: "v=0", voice: "marin", purpose: "lab" })).status === 403);
  check("a request from another site is refused", (await fetch(base + "/api/plan", { method: "POST", headers: { "Content-Type": "application/json", Origin: "https://elsewhere.example" }, body: "{}" })).status === 403);

  // Per-visitor limit: the demo allows 6 question banks a day. These are refused as invalid (400) but still counted.
  const codes = [];
  for (let i = 0; i < 8; i++) codes.push((await post("/api/plan", { mode: "nope", material: "x" })).status);
  check("the seventh question-bank request in a day is stopped", codes.slice(0, 6).every((c) => c === 400) && codes[6] === 429 && codes[7] === 429, codes.join(","));
  const limited = await post("/api/plan", { mode: "nope", material: "x" });
  const body = await limited.json();
  check("the refusal is friendly and says when to come back", /today's limit/.test(body.error) && Number(limited.headers.get("retry-after")) > 0 && body.code === "rate_limited", body.error);
  check("another visitor is not affected", (await post("/api/plan", { mode: "nope", material: "x" }, "203.0.113.20")).status === 400);

  // Voice sessions: the limit (2 in this run) applies before OpenAI is ever called.
  const live = [];
  for (let i = 0; i < 3; i++) live.push((await post("/api/live", { sdp: "v=0\r\n", voice: "marin", purpose: "session" }, "198.51.100.99")).status);
  check("the third voice session for one visitor is stopped", live[0] !== 429 && live[1] !== 429 && live[2] === 429, live.join(","));

  // The Home screen in demo mode.
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  await page.goto(`${base}/?voice=mock`, { waitUntil: "load" });
  await page.waitForTimeout(1500);
  const home = await page.evaluate(() => ({
    quick: document.querySelector('input[name="mode"]:checked')?.closest("label")?.textContent.trim(),
    disabled: [...document.querySelectorAll('input[name="mode"]:disabled')].length,
    note: document.body.textContent.includes("This is the hosted demo"),
    lab: !!document.querySelector('a[href="/lab"]'),
    heading: [...document.querySelectorAll("h2")].map((h) => h.textContent.trim()).find((t) => /warm-up$/.test(t)) ?? null,
    // The round lengths Home previews (m:ss each), added up.
    roundsSec: [...document.querySelectorAll('[aria-label="Rounds"] li span')]
      .map((x) => x.textContent.trim())
      .filter((x) => /^\d+:\d\d$/.test(x))
      .reduce((a, x) => a + Number(x.split(":")[0]) * 60 + Number(x.split(":")[1]), 0),
  }));
  check("Home offers five-minute 'Something else' warm-ups only, and says why", home.quick === "Something else" && home.disabled === 3 && home.note && !home.lab, JSON.stringify(home));
  // The preview once showed a ten-minute plan under a five-minute heading.
  check("the rounds Home previews add up to the five minutes it starts", /5-minute/.test(home.heading ?? "") && home.roundsSec === 300, `${home.heading}, ${home.roundsSec} s`);
  await page.screenshot({ path: join(root, "test-results/screenshots/demo-home.png"), fullPage: true });
  await browser.close();
} catch (e) {
  ok = false;
  console.log(`FAIL ${String(e).slice(0, 300)}`);
} finally {
  server.kill();
  mkdirSync(join(root, "test-results"), { recursive: true });
  writeFileSync(join(root, "test-results/demo-guards.json"), JSON.stringify({ pass: ok, checks }, null, 2));
}
console.log(ok ? "\nDemo guards pass." : "\nDemo guards FAILED.");
process.exit(ok ? 0 : 1);
