// Measures what "budget mode" (turn-based: transcribe → small model → TTS)
// costs, with real API calls on recorded answers, then scales to a session.
//
//   NODE_USE_ENV_PROXY=1 node scripts/measure-budget-cost.mjs
//
// Prices (OpenAI pricing page, Nov 2026): gpt-transcribe $0.0045/min;
// gpt-6-luna $0.10 / $0.50 per 1M input / output tokens (cached input $0.01);
// gpt-4o-mini-tts $0.60 per 1M text tokens in, $12 per 1M audio tokens out
// (1 audio token per 50 ms → $0.0144 per minute of speech).
import { readFileSync, writeFileSync, readdirSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const key = process.env.OPENAI_API_KEY || "sk-dummy";
const H = { Authorization: `Bearer ${key}` };
const PRICE = { transcribeMin: 0.0045, lunaIn: 0.1e-6, lunaCached: 0.01e-6, lunaOut: 0.5e-6, ttsTextIn: 0.6e-6, ttsAudioPerMin: 12e-6 * 1200 };

const persona = readFileSync(join(root, "lib/voice/session-config.ts"), "utf8").match(/SESSION_PERSONA = `([\s\S]*?)`;/)[1];
const clipsDir = join(root, "tests/timing/fixtures/clips");
const answers = readdirSync(clipsDir).filter((f) => /^a\d+\.wav$/.test(f)).sort();

const wavSeconds = (buf) => (buf.length - 44) / (24000 * 2);
const mp3Seconds = (buf) => (buf.length * 8) / 128000; // the TTS endpoint returns 128 kbps MP3 (MPEG-2, 24 kHz)

let history = [{ role: "developer", content: "Round: Loosen up. Friendly get-to-know-you conversation, one short question at a time." }];
const tot = { userSec: 0, aiSec: 0, lunaIn: 0, lunaCached: 0, lunaOut: 0, ttsChars: 0, turns: 0, latency: [] };

for (const f of answers) {
  const wav = readFileSync(join(clipsDir, f));
  const t0 = Date.now();
  // 1. Transcribe the user's turn.
  const form = new FormData();
  form.set("model", "gpt-transcribe");
  form.set("file", new Blob([wav], { type: "audio/wav" }), "turn.wav");
  const tr = await (await fetch("https://api.openai.com/v1/audio/transcriptions", { method: "POST", headers: H, body: form })).json();
  tot.userSec += wavSeconds(wav);
  history.push({ role: "user", content: tr.text ?? "" });
  // 2. The partner's reply from the small model.
  const r = await (await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: { ...H, "Content-Type": "application/json" },
    body: JSON.stringify({ model: "gpt-6-luna", reasoning: { effort: "none" }, instructions: persona, input: history, store: false, max_output_tokens: 120 }),
  })).json();
  const reply = r.output?.find((o) => o.type === "message")?.content?.[0]?.text ?? "Tell me more.";
  tot.lunaIn += (r.usage?.input_tokens ?? 0) - (r.usage?.input_tokens_details?.cached_tokens ?? 0);
  tot.lunaCached += r.usage?.input_tokens_details?.cached_tokens ?? 0;
  tot.lunaOut += r.usage?.output_tokens ?? 0;
  history.push({ role: "assistant", content: reply });
  // 3. Speak it.
  const tts = await fetch("https://api.openai.com/v1/audio/speech", {
    method: "POST",
    headers: { ...H, "Content-Type": "application/json" },
    body: JSON.stringify({ model: "gpt-4o-mini-tts", voice: "marin", input: reply, response_format: "mp3" }),
  });
  const mp3 = Buffer.from(await tts.arrayBuffer());
  tot.aiSec += mp3Seconds(mp3);
  tot.ttsChars += reply.length;
  tot.latency.push((Date.now() - t0) / 1000);
  tot.turns++;
  process.stdout.write(`.`);
}

const cost = {
  transcribe: (tot.userSec / 60) * PRICE.transcribeMin,
  luna: tot.lunaIn * PRICE.lunaIn + tot.lunaCached * PRICE.lunaCached + tot.lunaOut * PRICE.lunaOut,
  tts: (tot.ttsChars / 4) * PRICE.ttsTextIn + (tot.aiSec / 60) * PRICE.ttsAudioPerMin,
};
const measuredMin = (tot.userSec + tot.aiSec) / 60;
const perTalkMin = (cost.transcribe + cost.luna + cost.tts) / measuredMin;
// A 10-minute session: about 4.5 min of the user talking and 3.5 min of the partner
// (the rest is pauses, drills and transitions). Luna's cost grows with history, so
// scale its share by turns rather than minutes.
const sessionTurns = tot.turns * (8 / measuredMin);
const est10 = {
  transcribe: 4.5 * PRICE.transcribeMin,
  tts: 3.5 * PRICE.ttsAudioPerMin + (tot.ttsChars / tot.turns) * sessionTurns * 0.25 * PRICE.ttsTextIn,
  luna: (cost.luna / tot.turns) * sessionTurns * 1.6, // history is longer later in a real session
};
const out = {
  measured: { turns: tot.turns, userTalkSec: +tot.userSec.toFixed(1), aiTalkSec: +tot.aiSec.toFixed(1), tokens: { lunaIn: tot.lunaIn, lunaCached: tot.lunaCached, lunaOut: tot.lunaOut }, costUsd: Object.fromEntries(Object.entries(cost).map(([k, v]) => [k, +v.toFixed(5)])), perTalkMinuteUsd: +perTalkMin.toFixed(4) },
  latencySec: { median: +[...tot.latency].sort((a, b) => a - b)[Math.floor(tot.latency.length / 2)].toFixed(2), max: +Math.max(...tot.latency).toFixed(2) },
  tenMinuteSessionUsd: { ...Object.fromEntries(Object.entries(est10).map(([k, v]) => [k, +v.toFixed(4)])), total: +(est10.transcribe + est10.tts + est10.luna).toFixed(3) },
  liveForComparisonUsd: { gptLive10min: 0.5 },
};
mkdirSync(join(root, "test-results"), { recursive: true });
writeFileSync(join(root, "test-results/budget-mode-cost.json"), JSON.stringify(out, null, 2));
console.log("\n" + JSON.stringify(out, null, 2));
