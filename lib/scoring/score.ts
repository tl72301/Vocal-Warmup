import type { Mode, RoundId } from "@/lib/conductor/plan";

/**
 * The scoring engine. Pure functions: the same inputs always
 * give the same numbers, and code computes every number (rule 2).
 *
 * Sub-scores, each 0–100:
 * - Speed: each Game speed answer's start, averaged: full marks for a natural
 *          pause (up to 2.5 s), less for a long one, none by 5 s (a freeze).
 * - Flow: 60% pace (1 inside 120–170 wpm, falling to 0 at 40 wpm outside)
 *         + 40% pauses (1 − min(1, long pauses per minute ÷ 4)).
 * - Recall: 100 × min(1, sprint count ÷ 15 per 30 s).
 * Warm-up score: mode-weighted sum of Speed and Flow over the Game speed
 * answers and Recall from the Speed round's sprints. Sub-scores that were not
 * measured are left out and the weights re-normalized, rather than scored 0.
 *
 * Changed in SCORE_VERSION 2:
 * - No Warm-up score without at least three Game speed answers (a score could
 *   rest on Recall alone: 100 for ending after the drills).
 * - The scale is the same for everyone, every session. It used to switch to
 *   the user's own fastest and slowest session after three sessions, which
 *   changed what the number meant and made it twitchy.
 * - Lock in no longer counts toward Speed or Flow: it is told to be unhurried.
 * - The opener isn't scored (its measurement wasn't reliable with a live
 *   voice); its length is shown as information.
 * - Recall's full marks moved from 8 to 15 items in 30 s (real sprints were
 *   14 and 16; everything scored 100).
 * Changed in SCORE_VERSION 3:
 * - Game speed's opening, what carries it on and a false start before it are
 *   not scored answers (the scorecard counted the opening as one of the three
 *   answers a score needs, where the checker counted the answers after it).
 *   The scale and the formula are unchanged.
 * Changed in SCORE_VERSION 4:
 * - Speed no longer rewards the shortest pause. A beat to think is part of a
 *   good answer: starting within 2.5 s gets full marks, and only a longer
 *   pause gets less, down to none at 5 s, where the app already treats it as
 *   a freeze. It was 1 s for full marks and none by 4 s, so ordinary
 *   considered answers lost points (real Game speed answers: median 1.9 s,
 *   three in four under 2.9 s). Speed is now the average over the answers
 *   rather than their median, so a long pause counts a little whatever the
 *   others were. The same four answers in the general mode score 94 started
 *   after 1 s and after 2.5 s, and 74 after 3.5 s (52 on the old scale).
 * Warm-up gain ((Speed+Flow)/2 in Game speed minus the same in round 1) is
 * still computed for the numbers export, and not shown.
 * Flow without word counts (no transcript) is partial: its number is kept, and the
 * score is marked and left out of bests (partialParts, read from stored fields).
 */

/** Bumped when scores stop being comparable with older stored ones. */
export const SCORE_VERSION = 4;
/** Fewer Game speed answers than this: no Speed, no Flow, no Warm-up score. */
export const MIN_SCORED_ANSWERS = 3;

export interface Thresholds {
  /** Game speed's own timings: two starts within 60% of the way from tSlow to tFast raise the level, one at tSlow lowers it. Not the score's. */
  tFast: number;
  tSlow: number;
  /** The score's Speed: a start up to this many seconds gets full marks... */
  startFullSec: number;
  /** ...and one this long or longer gets none (where Game speed treats it as a freeze). */
  startZeroSec: number;
  paceLow: number;
  paceHigh: number;
  paceFalloff: number;
  longPauseSec: number;
  pausesPerMinZero: number;
  recallPer30s: number;
}

/**
 * The same for everyone. Game speed's 1–4 s: two answers started within 2.2 s
 * make the questions harder, one at 4 s makes the next easier. The score's
 * 2.5–5 s: real answers to real questions start after 1.3–2.9 s (half of
 * them), so a considered start counts in full and only a long pause counts less.
 */
export const DEFAULT_THRESHOLDS: Thresholds = {
  tFast: 1.0,
  tSlow: 4.0,
  startFullSec: 2.5,
  startZeroSec: 5.0,
  paceLow: 120,
  paceHigh: 170,
  paceFalloff: 40,
  longPauseSec: 2.0,
  pausesPerMinZero: 4,
  recallPer30s: 15,
};

export const WEIGHTS: Record<Mode, { speed: number; flow: number; recall: number; opener: number }> = {
  // The opener's share (0.25 in Interview, 0.3 in Presentation) is left out: the rest re-normalize.
  interview: { speed: 0.35, flow: 0.25, recall: 0.15, opener: 0 },
  exam: { speed: 0.35, flow: 0.15, recall: 0.5, opener: 0 },
  presentation: { speed: 0.2, flow: 0.4, recall: 0.1, opener: 0 },
  quick: { speed: 0.5, flow: 0.2, recall: 0.3, opener: 0 },
};

export interface Answer {
  round: RoundId | null;
  /** Response start, seconds. */
  responseSec: number;
  /** Words in the answer's transcript, when known. */
  words: number | null;
  /** Seconds of detected speech in the answer. */
  speechSec: number;
  /** From the answer's start to the end of its last speech, pauses included (pace is words over this). */
  spanSec?: number;
  /** Silences longer than the threshold inside the answer. */
  longPauses: number;
  /** Part of Game speed's opening (the opening, what carried it on, a false start): never scored. */
  opening?: boolean;
}

export interface Sprint {
  category: string;
  count: number;
  durationSec: number;
}

export interface Opener {
  seconds: number;
  window: [number, number];
}

export interface ScoreInput {
  mode: Mode;
  answers: Answer[];
  sprints: Sprint[];
  opener: Opener | null;
  thresholds?: Thresholds;
}

export interface Scorecard {
  warmup: number | null;
  gain: number | null;
  sub: { speed: number | null; flow: number | null; recall: number | null; opener: number | null };
  /** Weights actually used (re-normalized over measured sub-scores). */
  weights: { speed: number; flow: number; recall: number; opener: number };
  medianResponseSec: number | null;
  paceWpm: number | null;
  answersScored: number;
}

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const round = (x: number | null) => (x === null ? null : Math.round(x));

export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const a = [...xs].sort((p, q) => p - q);
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

/** Stored sessions keep the thresholds they were scored with; fields added since come from the defaults. */
export const withDefaults = (t?: Partial<Thresholds> | null): Thresholds => ({ ...DEFAULT_THRESHOLDS, ...(t ?? {}) });

/** One answer's start, 0–100: full marks for a natural pause, less for a long one, none at a freeze. */
export function startScore(sec: number, t: Thresholds = DEFAULT_THRESHOLDS): number {
  return 100 * clamp01((t.startZeroSec - sec) / (t.startZeroSec - t.startFullSec));
}

/** Speed: the average of the answers' start scores (null without answers). */
export function speedScore(startsSec: readonly number[], t: Thresholds = DEFAULT_THRESHOLDS): number | null {
  if (!startsSec.length) return null;
  return startsSec.reduce((a, x) => a + startScore(x, t), 0) / startsSec.length;
}

export function paceScore(wpm: number, t: Thresholds = DEFAULT_THRESHOLDS): number {
  if (wpm >= t.paceLow && wpm <= t.paceHigh) return 1;
  const off = wpm < t.paceLow ? t.paceLow - wpm : wpm - t.paceHigh;
  return clamp01(1 - off / t.paceFalloff);
}

export function pauseScore(longPauses: number, speechSec: number, t: Thresholds = DEFAULT_THRESHOLDS): number {
  if (speechSec <= 0) return 1;
  const perMin = longPauses / (speechSec / 60);
  return 1 - Math.min(1, perMin / t.pausesPerMinZero);
}

/** Flow over a group of answers, pooled (pace from all their words over all their speech). */
export function flowScore(answers: Answer[], t: Thresholds = DEFAULT_THRESHOLDS): { score: number | null; wpm: number | null } {
  const speech = answers.reduce((a, x) => a + x.speechSec, 0);
  if (speech < 2) return { score: null, wpm: null };
  const pauses = answers.reduce((a, x) => a + x.longPauses, 0);
  // Speaking rate counts the whole answer, pauses included (as the 120–170 wpm range does);
  // older logs without a span fall back to speech time.
  const withWords = answers.filter((a) => a.words !== null && a.speechSec > 0);
  const wordSpeech = withWords.reduce((a, x) => a + (x.spanSec ?? x.speechSec), 0);
  const words = withWords.reduce((a, x) => a + (x.words ?? 0), 0);
  const wpm = wordSpeech >= 2 && words > 0 ? (words / wordSpeech) * 60 : null;
  const p = pauseScore(pauses, speech, t);
  // Without transcripts, flow rests on pauses alone.
  const score = wpm === null ? 100 * p : 100 * (0.6 * paceScore(wpm, t) + 0.4 * p);
  return { score, wpm };
}

export function recallScore(sprints: Sprint[], t: Thresholds = DEFAULT_THRESHOLDS): number | null {
  const valid = sprints.filter((s) => s.durationSec >= 10);
  if (!valid.length) return null;
  const per = valid.map((s) => Math.min(1, (s.count * (30 / s.durationSec)) / t.recallPer30s));
  return (100 * per.reduce((a, b) => a + b, 0)) / per.length;
}

export function openerScore(o: Opener | null): number | null {
  if (!o) return null;
  const [lo, hi] = o.window;
  if (o.seconds >= lo && o.seconds <= hi) return 100;
  if (o.seconds < lo) return 100 * clamp01((o.seconds - lo / 2) / (lo / 2));
  return 100 * clamp01((hi * 1.5 - o.seconds) / (hi / 2));
}

/** Speed and Flow averaged (either alone if only one is measured). */
function speedFlow(answers: Answer[], t: Thresholds): number | null {
  const s = speedScore(answers.map((a) => a.responseSec), t);
  const f = flowScore(answers, t).score;
  const parts = [s, f].filter((x): x is number => x !== null);
  return parts.length ? parts.reduce((a, b) => a + b, 0) / parts.length : null;
}

const FINAL_ROUNDS: (RoundId | null)[] = ["game"];

export function scoreSession(input: ScoreInput): Scorecard {
  const t = withDefaults(input.thresholds);
  // Lab sessions and older logs have no rounds: score all their answers.
  const hasRounds = input.answers.some((a) => a.round !== null);
  // The opening is theirs to give, however long they take to begin it: only the answers after it count.
  const final = (hasRounds ? input.answers.filter((a) => FINAL_ROUNDS.includes(a.round)) : input.answers).filter((a) => !a.opening);
  const first = input.answers.filter((a) => a.round === "loosen");

  const med = median(final.map((a) => a.responseSec));
  const enough = final.length >= MIN_SCORED_ANSWERS;
  const flow = enough ? flowScore(final, t) : { score: null, wpm: null };
  const sub = {
    speed: enough ? speedScore(final.map((a) => a.responseSec), t) : null,
    flow: flow.score,
    recall: recallScore(input.sprints, t),
    opener: openerScore(input.opener),
  };

  const w = WEIGHTS[input.mode];
  const keys = (["speed", "flow", "recall", "opener"] as const).filter((k) => sub[k] !== null && w[k] > 0);
  const total = keys.reduce((a, k) => a + w[k], 0);
  const weights = { speed: 0, flow: 0, recall: 0, opener: 0 };
  for (const k of keys) weights[k] = w[k] / total;
  // A Warm-up score needs Speed: Recall alone (the drills) says nothing about the questions.
  const warmup = total > 0 && sub.speed !== null ? keys.reduce((a, k) => a + weights[k] * (sub[k] as number), 0) : null;

  // Gain needs a few answers on both sides to mean anything.
  const before = first.length >= 2 ? speedFlow(first, t) : null;
  const after = final.length >= 2 ? speedFlow(final, t) : null;
  const gain = before !== null && after !== null ? after - before : null;

  return {
    warmup: round(warmup),
    gain: round(gain),
    sub: { speed: round(sub.speed), flow: round(sub.flow), recall: round(sub.recall), opener: round(sub.opener) },
    weights,
    medianResponseSec: med,
    paceWpm: flow.wpm === null ? null : Math.round(flow.wpm),
    answersScored: final.length,
  };
}

/** What a part of the Warm-up score is called on screen. */
export const PART_NAMES = { speed: "Speed", flow: "Flow", recall: "Recall" } as const;
export type ScoredPart = keyof typeof PART_NAMES;

/**
 * The parts this mode's Warm-up score is built from that weren't measured this time.
 * The score itself re-normalizes over what was measured; this says
 * what it is missing, so a partial score isn't set beside complete ones as a best
 * (Exam with Recall missing scored 100 where a sprint naming nothing scored 50).
 */
export function missingParts(mode: Mode, card: Pick<Scorecard, "sub">): ScoredPart[] {
  const w = WEIGHTS[mode];
  return (Object.keys(PART_NAMES) as ScoredPart[]).filter((k) => w[k] > 0 && card.sub[k] === null);
}

/**
 * Parts measured only in part. Flow without word counts (no transcript) rests on pauses
 * alone: its number stands, but a score built on it isn't compared with complete ones.
 * Read from the stored scorecard, so older sessions are judged the same way without rewriting them.
 */
export function partialParts(mode: Mode, card: Pick<Scorecard, "sub" | "paceWpm">): ScoredPart[] {
  return WEIGHTS[mode].flow > 0 && card.sub.flow !== null && card.paceWpm === null ? ["flow"] : [];
}

/** A Warm-up score built from every part its mode weighs, each fully measured: the only kind compared as a personal best. */
export const isComplete = (mode: Mode, card: Pick<Scorecard, "warmup" | "sub" | "paceWpm">): boolean =>
  card.warmup !== null && missingParts(mode, card).length === 0 && partialParts(mode, card).length === 0;

/** The live dial: Speed and Flow over the last three answers, 0–1. Never shown as a number. */
export function dialValue(answers: Answer[], t: Thresholds = DEFAULT_THRESHOLDS): number | null {
  const last = answers.filter((a) => !a.opening).slice(-3);
  if (!last.length) return null;
  const v = speedFlow(last, withDefaults(t));
  return v === null ? null : v / 100;
}

/**
 * The user's own fastest and slowest session medians, kept at least 1 s apart.
 * No longer used for the score (see the header); kept for the calibration
 * script and older exports.
 */
export function personalThresholds(sessionMedians: number[], base: Thresholds = DEFAULT_THRESHOLDS): Thresholds {
  if (sessionMedians.length < 3) return base;
  let lo = Math.min(...sessionMedians);
  let hi = Math.max(...sessionMedians);
  if (hi - lo < 1) {
    const mid = (hi + lo) / 2;
    lo = Math.max(0.2, mid - 0.5);
    hi = lo + 1;
  }
  return { ...base, tFast: lo, tSlow: hi };
}
