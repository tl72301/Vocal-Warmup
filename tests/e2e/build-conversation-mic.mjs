// A fake microphone for whole-session tests: the 20 recorded answers, one
// after another with 3-7 s of quiet between them, speech from the first second.
// Writes tests/timing/fixtures/build/conversation-mic.wav (gitignored).
import { writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CLIP_RATE, MIC_RATE, encodeWav, readWav, resample } from "../timing/build-fixtures.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const clips = join(root, "tests/timing/fixtures/clips");
const out = join(root, "tests/timing/fixtures/build/conversation-mic.wav");

const gaps = [3.2, 5.5, 4.1, 6.8, 3.6, 5.0, 4.4, 6.1, 3.9, 5.7];
const parts = [];
let total = Math.round(1.0 * MIC_RATE);
for (let i = 1; i <= 20; i++) {
  const { samples, sampleRate } = readWav(join(clips, `a${String(i).padStart(2, "0")}.wav`));
  const up = resample(samples, sampleRate ?? CLIP_RATE, MIC_RATE);
  parts.push({ at: total, data: up });
  total += up.length + Math.round(gaps[i % gaps.length] * MIC_RATE);
}
const mix = new Float32Array(total);
for (const p of parts) mix.set(p.data, p.at);
const int16 = new Int16Array(mix.length);
for (let i = 0; i < mix.length; i++) int16[i] = Math.max(-32768, Math.min(32767, Math.round(mix[i] * 32767)));
writeFileSync(out, encodeWav(int16, MIC_RATE));
console.log(`wrote ${out}: ${(total / MIC_RATE).toFixed(1)} s`);
