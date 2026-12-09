/**
 * Proof mode's check: backward digit span.
 * Code makes the digit strings, fixed recordings say them, the user says them
 * back in reverse, and code scores the longest string they got right. The live
 * model is not involved, and nothing here is a judgement: it is the user's own
 * before-and-after number, to compare with their rest sessions.
 *
 * Pure and deterministic for a given seed.
 */

export const START_LEN = 3;
export const MAX_LEN = 9;
/** Seconds one check lasts. */
export const CHECK_SEC = 60;
/** Seconds between digits (the classic one-per-second pace). */
export const DIGIT_GAP_SEC = 1.0;

/** How long the user has to answer a string of `len` digits. */
export const answerWindowSec = (len: number) => 2.5 + len * 1.5;
/** Roughly how long a trial takes, cue and scoring included. */
export const trialSec = (len: number) => len * DIGIT_GAP_SEC + 1.2 + answerWindowSec(len) + 1.5;

/**
 * A string of `len` digits at a steady difficulty: no digit twice in a row,
 * and no run of three counting up or down (those are easier to hold).
 */
export function makeDigits(len: number, rnd: () => number): number[] {
  const out: number[] = [];
  while (out.length < len) {
    const d = Math.floor(rnd() * 10);
    const a = out[out.length - 1];
    const b = out[out.length - 2];
    if (d === a) continue;
    if (a !== undefined && b !== undefined && a - b === d - a && Math.abs(d - a) === 1) continue;
    out.push(d);
  }
  return out;
}

const WORDS: Record<string, number> = {
  zero: 0, oh: 0, o: 0, nought: 0,
  one: 1, won: 1,
  two: 2, to: 2, too: 2,
  three: 3,
  four: 4, for: 4, fore: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8, ate: 8,
  nine: 9,
};

/** The digits someone said, from a transcript: "7 3 nine", "739", "seven, three, nine". */
export function parseDigits(transcript: string): number[] {
  const out: number[] = [];
  for (const token of transcript.toLowerCase().match(/\d|[a-z]+/g) ?? []) {
    if (/^\d$/.test(token)) out.push(Number(token));
    else if (token in WORDS) out.push(WORDS[token]);
  }
  return out;
}

export function isReverse(target: number[], said: number[]): boolean {
  if (said.length !== target.length) return false;
  return target.every((d, i) => said[target.length - 1 - i] === d);
}

/**
 * The staircase: start at three digits; a correct answer moves up one; a miss
 * gets one more try at the same length; two misses at a length end the check.
 * The span is the longest length answered correctly (0 if none).
 */
export class Staircase {
  length = START_LEN;
  span = 0;
  done = false;
  readonly trials: { len: number; correct: boolean }[] = [];
  private misses = 0;

  record(correct: boolean): void {
    if (this.done) return;
    this.trials.push({ len: this.length, correct });
    if (correct) {
      this.span = Math.max(this.span, this.length);
      this.misses = 0;
      this.length++;
      if (this.length > MAX_LEN) this.done = true;
    } else if (++this.misses >= 2) {
      this.done = true;
    }
  }
}

/** Average change (after − before) over sessions that have both numbers. */
export function averageChange(pairs: { before: number | null; after: number | null }[]): { n: number; before: number; after: number; change: number } | null {
  const ok = pairs.filter((p): p is { before: number; after: number } => p.before !== null && p.after !== null);
  if (!ok.length) return null;
  const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
  const before = mean(ok.map((p) => p.before));
  const after = mean(ok.map((p) => p.after));
  return { n: ok.length, before, after, change: after - before };
}
