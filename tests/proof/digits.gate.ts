import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { transcribe } from "@/lib/drills/openai";
import { isReverse, parseDigits } from "@/lib/proof/digit-span";

/**
 * Proof mode's audio path, with real calls: spoken digit answers (made with
 * text-to-speech in voices other than the app's) → gpt-transcribe → code reads
 * the digits. The check only works if this is reliable.
 *   NODE_USE_ENV_PROXY=1 npx vitest run --config vitest.gate.config.mts tests/proof
 */
const key = process.env.OPENAI_API_KEY || "sk-dummy";
const WORD = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
const CASES: { target: number[]; voice: string; said: number[] }[] = [
  { target: [7, 3, 9], voice: "alloy", said: [9, 3, 7] },
  { target: [4, 0, 2, 8], voice: "ash", said: [8, 2, 0, 4] },
  { target: [6, 1, 9, 3, 5], voice: "coral", said: [5, 3, 9, 1, 6] },
  { target: [2, 8, 4, 7, 0, 5], voice: "sage", said: [5, 0, 7, 4, 8, 2] },
  { target: [9, 2, 6, 0, 3, 8, 1], voice: "verse", said: [1, 8, 3, 0, 6, 2, 9] },
  { target: [3, 5, 1], voice: "ballad", said: [1, 5, 3] },
  { target: [8, 0, 6, 2], voice: "alloy", said: [2, 6, 0, 8] },
  // Wrong answers must be scored wrong: forwards, and one digit off.
  { target: [5, 2, 7, 4], voice: "coral", said: [5, 2, 7, 4] },
  { target: [1, 9, 4, 6, 3], voice: "ash", said: [3, 6, 4, 8, 1] },
];

it("spoken digit answers are read correctly", async () => {
  const rows = [];
  for (const c of CASES) {
    const tts = await fetch("https://api.openai.com/v1/audio/speech", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: "gpt-4o-mini-tts", voice: c.voice, input: c.said.map((d) => WORD[d]).join(", ") + ".", instructions: "Say each number clearly, one at a time, at a natural pace, as if recalling them.", response_format: "wav" }),
    });
    expect(tts.ok).toBe(true);
    const audio = new Blob([await tts.arrayBuffer()], { type: "audio/wav" });
    const text = await transcribe(key, audio, "answer.wav", "single digits from zero to nine, said one at a time");
    const heard = parseDigits(text);
    rows.push({ said: c.said.join(""), heard: heard.join(""), text, readRight: heard.join("") === c.said.join(""), scoredCorrect: isReverse(c.target, heard), shouldBeCorrect: isReverse(c.target, c.said) });
  }
  mkdirSync(join(__dirname, "results"), { recursive: true });
  writeFileSync(join(__dirname, "results", "digits.json"), JSON.stringify(rows, null, 2));
  console.table(rows.map((r) => ({ said: r.said, heard: r.heard, read: r.readRight, scored: r.scoredCorrect === r.shouldBeCorrect })));
  expect(rows.every((r) => r.readRight)).toBe(true);
  expect(rows.every((r) => r.scoredCorrect === r.shouldBeCorrect)).toBe(true);
});
