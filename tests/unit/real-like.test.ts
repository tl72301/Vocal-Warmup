import { describe, expect, it } from "vitest";
import type { LogEvent } from "@/lib/events/log";
import { answersFromLog, scoreInputFromLog } from "@/lib/scoring/from-log";
import { scoreSession } from "@/lib/scoring/score";

/**
 * A session shaped like real ones on one laptop, built
 * from known ground truth, so the whole scoring path can be checked against
 * it. What the real voice did that the test voice didn't:
 * - it says "mm-hm" while the user pauses mid-answer;
 * - it sometimes asks a very short follow-up ("Why that?");
 * - the audio clock runs at about 0.72 of real time while it is connected;
 * - its transcripts arrive as small pieces that can split a word.
 */
const RATE = 0.72;

interface Truth {
  starts: number[];
  words: number;
  spanSec: number;
}

function realLike(seed: number): { log: LogEvent[]; truth: Truth } {
  let x = seed;
  const rand = () => ((x = (x * 1103515245 + 12345) % 2147483648), x / 2147483648);
  const ev: LogEvent[] = [{ t: 0, type: "note", data: { round: "game" } }];
  const truth: Truth = { starts: [], words: 0, spanSec: 0 };
  // Real seconds → the audio clock's seconds (slow by RATE throughout: the voice is connected).
  const A = (real: number) => +(real * RATE).toFixed(4);
  const at = (type: LogEvent["type"], real: number, data?: Record<string, unknown>, late = 0) => ev.push({ t: Math.round((real + late) * 1000), type, at: A(real), ...(data ? { data } : {}) });
  const aiSays = (real: number, dur: number, words: number, q: boolean) => {
    ev.push({ t: Math.round((real - 0.15) * 1000), type: "ai_transcript", data: { words, q } });
    at("ai_audio_start", real);
    at("ai_audio_end", real + dur, undefined, 0.35);
  };
  const userSays = (real: number, dur: number, words: number) => {
    at("speech_start", real, undefined, 0.15);
    at("speech_end", real + dur, undefined, 0.5);
    // Transcript pieces: one to three per second, some splitting a word in two.
    const pieces: string[] = [];
    for (let w = 0; w < words; w++) pieces.push(w % 7 === 3 ? " hal" : " word", ...(w % 7 === 3 ? ["ves"] : []));
    pieces.forEach((text, i) => ev.push({ t: Math.round((real + 0.4 + (dur * i) / pieces.length) * 1000), type: "user_transcript", data: { text } }));
  };
  let t = 5;
  for (let q = 0; q < 8; q++) {
    aiSays(t, 3, 11, true);
    t += 3;
    const gap = 0.9 + rand() * 2.4;
    truth.starts.push(gap);
    t += gap;
    at("response_start", t, { seconds: +(gap * RATE).toFixed(4) }, 0.15);
    // First part of the answer, a pause with an "mm-hm", then the rest.
    const first = 4 + rand() * 3;
    userSays(t, first, Math.round(first * 2.5));
    const pause = 0.9;
    aiSays(t + first + 0.5, 0.35, 1, false);
    const carryOn = t + first + pause;
    at("response_start", carryOn, { seconds: +(0.05 * RATE).toFixed(4) }, 0.15);
    const second = 3 + rand() * 3;
    userSays(carryOn, second, Math.round(second * 2.5));
    truth.words += Math.round(first * 2.5) + Math.round(second * 2.5);
    truth.spanSec += first + pause + second;
    t = carryOn + second + 1.2;
    // Sometimes a very short follow-up, which is a real question.
    if (q % 3 === 1) {
      aiSays(t, 0.9, 2, true);
      t += 0.9;
      const g2 = 0.8 + rand() * 1.5;
      truth.starts.push(g2);
      t += g2;
      at("response_start", t, { seconds: +(g2 * RATE).toFixed(4) }, 0.15);
      userSays(t, 4, 10);
      truth.words += 10;
      truth.spanSec += 4;
      t += 4 + 1.2;
    }
  }
  // Both clocks, every half second.
  for (let s = 0; s <= t + 2; s += 0.5) ev.push({ t: Math.round(s * 1000), type: "clock", at: A(s), data: { wall: s } });
  return { log: ev.sort((a, b) => a.t - b.t), truth };
}

describe("a session shaped like the real ones scores against its ground truth", () => {
  for (const seed of [1, 7, 42]) {
    it(`seed ${seed}: one answer per real question, in real time`, () => {
      const { log, truth } = realLike(seed);
      const answers = answersFromLog(log);
      // "Mm-hm" carry-ons are not answers; short follow-ups are.
      expect(answers).toHaveLength(truth.starts.length);
      answers.forEach((a, i) => expect(a.responseSec).toBeCloseTo(truth.starts[i], 1));
      // Words counted once, whole (not per transcript piece).
      expect(answers.reduce((n, a) => n + (a.words ?? 0), 0)).toBe(truth.words);
      // Pace over real time: the slow audio clock would have read it about 40% too fast.
      const card = scoreSession(scoreInputFromLog("presentation", log));
      const wpm = (truth.words / truth.spanSec) * 60;
      expect(Math.abs(card.paceWpm! - wpm)).toBeLessThan(8);
      expect(card.warmup).not.toBeNull();
    });
  }

  it("the same session without clock samples reads short, which is why they are logged", () => {
    const { log, truth } = realLike(7);
    const raw = answersFromLog(log.filter((e) => e.type !== "clock"));
    expect(raw[0].responseSec).toBeCloseTo(truth.starts[0] * RATE, 1);
  });
});
