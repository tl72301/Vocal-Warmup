import { describe, expect, it } from "vitest";
import type { LogEvent } from "@/lib/events/log";
import { answersFromLog, scoreInputFromLog } from "@/lib/scoring/from-log";
import {
  DEFAULT_THRESHOLDS,
  dialValue,
  flowScore,
  openerScore,
  paceScore,
  personalThresholds,
  recallScore,
  scoreSession,
  speedScore,
  startScore,
  withDefaults,
  type Answer,
  type Thresholds,
} from "@/lib/scoring/score";

const ans = (round: Answer["round"], responseSec: number, extra: Partial<Answer> = {}): Answer => ({
  round,
  responseSec,
  words: 30,
  speechSec: 12,
  longPauses: 0,
  ...extra,
});

describe("sub-scores", () => {
  it("a start after a natural pause gets full marks; only a long pause gets less, and a freeze none", () => {
    for (const sec of [0.2, 1.0, 1.9, 2.5]) expect(startScore(sec)).toBe(100);
    expect(startScore(3.0)).toBeCloseTo(80, 6);
    expect(startScore(3.5)).toBeCloseTo(60, 6);
    expect(startScore(4.0)).toBeCloseTo(40, 6);
    expect(startScore(5.0)).toBe(0);
    expect(startScore(7.0)).toBe(0);
  });

  it("Speed averages every answer's start, so a long pause counts a little whatever the others were", () => {
    expect(speedScore([])).toBeNull();
    expect(speedScore([1.0, 2.0, 2.5])).toBe(100);
    // A median would have hidden the 4-second pause entirely.
    expect(speedScore([1.0, 1.2, 4.0])).toBeCloseTo(80, 6);
  });

  it("is not a race: a quick start and a considered one score the same, a long pause less", () => {
    const answersAt = (sec: number) => [0, 1, 2, 3].map(() => ans("game", sec, { words: 30, speechSec: 12, spanSec: 12 }));
    const sprints = [{ category: "fruits", count: 12, durationSec: 30 }];
    const at = (sec: number) => scoreSession({ mode: "quick", answers: answersAt(sec), sprints, opener: null }).warmup;
    expect(at(1.0)).toBe(94);
    expect(at(2.5)).toBe(94);
    expect(at(3.5)).toBe(74);
  });

  it("the starts of real answers to real questions mostly count in full", () => {
    // Real Game speed answers, measured in real time: median 1.9 s, three in four under 2.9 s.
    const real = [3.1, 1.5, 3.2, 2.9, 1.2, 1.1, 1.7, 2.6, 0.8, 3.6, 1.7, 3.2, 1.5, 1.4, 3.7, 2, 2.2, 3.5];
    expect(real.filter((x) => startScore(x) === 100).length).toBe(10);
    expect(Math.round(speedScore(real)!)).toBe(87);
  });

  it("a session stored with older thresholds is scored on today's scale", () => {
    const old = { tFast: 1, tSlow: 4, paceLow: 120, paceHigh: 170, paceFalloff: 40, longPauseSec: 2, pausesPerMinZero: 4, recallPer30s: 15 } as unknown as Thresholds;
    expect(withDefaults(old)).toMatchObject({ startFullSec: 2.5, startZeroSec: 5 });
    const card = scoreSession({ mode: "quick", answers: [ans("game", 3.5), ans("game", 3.5), ans("game", 3.5)], sprints: [], opener: null, thresholds: old });
    expect(card.sub.speed).toBe(60);
  });

  it("Pace scores 1 inside 120–170 wpm, 0 at 40 wpm outside", () => {
    expect(paceScore(145)).toBe(1);
    expect(paceScore(100)).toBeCloseTo(0.5, 6);
    expect(paceScore(80)).toBe(0);
    expect(paceScore(190)).toBeCloseTo(0.5, 6);
  });

  it("Flow is 60% pace and 40% pauses", () => {
    // 30 words in 12 s = 150 wpm (pace 1). 1 long pause in 12 s = 5/min → pause score 0.
    const f = flowScore([ans("game", 1, { longPauses: 1 })]);
    expect(f.wpm).toBeCloseTo(150, 6);
    expect(f.score).toBeCloseTo(60, 6);
  });

  it("Recall normalizes sprints to 30 s against a target of 15 (real sprints were 14 and 16)", () => {
    expect(recallScore([{ category: "animals", count: 15, durationSec: 30 }])).toBe(100);
    expect(recallScore([{ category: "animals", count: 16, durationSec: 30 }])).toBe(100);
    expect(recallScore([{ category: "animals", count: 9, durationSec: 30 }])).toBe(60);
    expect(recallScore([{ category: "animals", count: 5, durationSec: 15 }])).toBeCloseTo(66.67, 1);
  });

  it("Opener is 100 inside the window and 0 at 50% outside it", () => {
    expect(openerScore({ seconds: 75, window: [60, 90] })).toBe(100);
    expect(openerScore({ seconds: 30, window: [60, 90] })).toBe(0);
    expect(openerScore({ seconds: 45, window: [60, 90] })).toBeCloseTo(50, 6);
    expect(openerScore({ seconds: 135, window: [60, 90] })).toBe(0);
  });
});

describe("scoreSession", () => {
  const answers = [
    ans("loosen", 2.4, { words: 20, speechSec: 10, longPauses: 1 }),
    ans("loosen", 2.0),
    ans("game", 1.2),
    ans("game", 0.9),
    ans("game", 1.0),
    ans("lockin", 6.0),
  ];

  it("weights by mode and re-normalizes over what was measured", () => {
    const card = scoreSession({ mode: "exam", answers, sprints: [{ category: "fruits", count: 6, durationSec: 30 }], opener: null });
    // Exam: speed .35, flow .15, recall .5, opener 0 (not used).
    expect(card.weights.opener).toBe(0);
    expect(card.weights.speed + card.weights.flow + card.weights.recall).toBeCloseTo(1, 9);
    // Speed is from the Game speed answers only: Lock in (told to be unhurried) doesn't count.
    expect(card.sub.speed).toBe(Math.round(speedScore([1.0])!));
    expect(card.answersScored).toBe(3);
    expect(card.warmup).not.toBeNull();
  });

  it("gives no Warm-up score without three Game speed answers, however good the drills were", () => {
    // Ending after the Speed round used to score 100 on Recall alone.
    const drillsOnly = scoreSession({ mode: "quick", answers: [ans("loosen", 2.0), ans("speed", 1.0)], sprints: [{ category: "fruits", count: 16, durationSec: 30 }], opener: null });
    expect(drillsOnly.warmup).toBeNull();
    expect(drillsOnly.sub.recall).toBe(100);
    const two = scoreSession({ mode: "quick", answers: [ans("game", 1.0), ans("game", 1.2), ans("lockin", 1.0), ans("lockin", 1.0)], sprints: [], opener: null });
    expect(two).toMatchObject({ warmup: null, sub: { speed: null, flow: null } });
  });

  it("doesn't score the opener: its share is left out", () => {
    for (const mode of ["interview", "presentation"] as const) {
      const card = scoreSession({ mode, answers, sprints: [], opener: { seconds: 3.5, window: [51, 69] } });
      expect(card.weights.opener).toBe(0);
      expect(card.weights.speed + card.weights.flow).toBeCloseTo(1, 9);
      // A 3.5-second "opener" (the voice cut in) no longer drags the score to the floor.
      expect(card.warmup).toBeGreaterThan(60);
    }
  });

  it("reports gain from round 1 to the final rounds", () => {
    const card = scoreSession({ mode: "quick", answers, sprints: [], opener: null });
    expect(card.gain).toBeGreaterThan(0);
  });

  it("gives the same numbers for the same input, every time", () => {
    const input = { mode: "interview" as const, answers, sprints: [{ category: "jobs", count: 7, durationSec: 30 }], opener: { seconds: 70, window: [60, 90] as [number, number] } };
    const a = JSON.stringify(scoreSession(input));
    for (let i = 0; i < 20; i++) expect(JSON.stringify(scoreSession(structuredClone(input)))).toBe(a);
  });

  it("never produces NaN when nothing was measured", () => {
    const card = scoreSession({ mode: "interview", answers: [], sprints: [], opener: null });
    expect(card).toMatchObject({ warmup: null, gain: null });
  });

  it("drives the dial from the last three answers, 0–1", () => {
    const v = dialValue(answers)!;
    expect(v).toBeGreaterThan(0);
    expect(v).toBeLessThanOrEqual(1);
  });
});

describe("personal thresholds", () => {
  it("switch to the user's own range after three sessions, at least 1 s wide", () => {
    expect(personalThresholds([1.2, 1.5]).tFast).toBe(DEFAULT_THRESHOLDS.tFast);
    const t = personalThresholds([1.2, 1.4, 1.5]);
    expect(t.tSlow - t.tFast).toBeCloseTo(1, 9);
    expect(personalThresholds([0.8, 2.5, 1.6])).toMatchObject({ tFast: 0.8, tSlow: 2.5 });
  });
});

describe("replay: a first real GPT-Live session", () => {
  // Response starts measured in that session, in order. A lab session has no
  // rounds, so all answers count as final.
  const starts = [0.27, 1.66, 0.94, 2.56, 2.33, 2.9, 1.99, 2.19, 1.83, 1.27];
  it("scores Speed from every response start: two over 2.5 s take a little off", () => {
    const card = scoreSession({ mode: "quick", answers: starts.map((s) => ans(null, s, { words: null })), sprints: [], opener: null });
    expect(card.medianResponseSec).toBeCloseTo(1.91, 6);
    // 2.56 s → 97.6 and 2.9 s → 84; the other eight count in full.
    expect(card.sub.speed).toBe(98);
  });
});

describe("from the event log", () => {
  const log: LogEvent[] = [
    { t: 0, type: "note", data: { round: "loosen", index: 0 } },
    { t: 1000, type: "ai_audio_start", at: 1.0 },
    { t: 3400, type: "ai_audio_end", at: 3.0 },
    { t: 4100, type: "speech_start", at: 4.0 },
    { t: 4100, type: "response_start", at: 4.0, data: { seconds: 1.0 } },
    { t: 4800, type: "user_transcript", data: { text: "I'm getting ready for a design interview" } },
    { t: 7000, type: "speech_end", at: 6.5 },
    { t: 9700, type: "speech_start", at: 9.6 },
    { t: 11000, type: "speech_end", at: 10.8 },
    { t: 12000, type: "ai_audio_start", at: 11.9 },
    { t: 20000, type: "note", data: { round: "game", index: 2 } },
    { t: 21000, type: "sprint_result", data: { category: "animals", count: 7, durationSec: 30 } },
  ];

  it("builds answers with speech time, long pauses and words", () => {
    const [a] = answersFromLog(log);
    expect(a.round).toBe("loosen");
    expect(a.responseSec).toBe(1.0);
    expect(a.speechSec).toBeCloseTo(2.5 + 1.2, 6);
    expect(a.longPauses).toBe(1); // 6.5 → 9.6 is a 3.1 s silence
    expect(a.words).toBe(7);
  });

  it("feeds the scorer", () => {
    const input = scoreInputFromLog("exam", log);
    expect(input.sprints).toEqual([{ category: "animals", count: 7, durationSec: 30 }]);
    expect(scoreSession(input).sub.recall).toBe(47);
  });
});

describe("freezes in Game speed", () => {
  it("an answer started after a freeze (5 s or more) in Game speed isn't scored; elsewhere it is", () => {
    const log: LogEvent[] = [
      { t: 0, type: "note", data: { round: "loosen" } },
      { t: 5000, type: "response_start", at: 5, data: { seconds: 6.2 } },
      { t: 100_000, type: "note", data: { round: "game" } },
      { t: 110_000, type: "response_start", at: 110, data: { seconds: 1.1 } },
      { t: 140_000, type: "response_start", at: 140, data: { seconds: 6.2 } },
      { t: 170_000, type: "response_start", at: 170, data: { seconds: 3.4 } },
    ];
    const got = answersFromLog(log).map((a) => [a.round, a.responseSec]);
    expect(got).toEqual([
      ["loosen", 6.2],
      ["game", 1.1],
      ["game", 3.4],
    ]);
  });
});

describe("backchannels, words and pace (from a real-voice test)", () => {
  // Game speed: the voice asks (10–13 s); the user answers from 14 s, pausing at 18 s;
  // the voice says "mm-hm" (18.6–19.0 s); the user carries on 19.8–26 s; the next question at 27 s.
  const log: LogEvent[] = [
    { t: 0, type: "note", data: { round: "game" } },
    { t: 10_000, type: "ai_audio_start", at: 10 },
    { t: 13_000, type: "ai_audio_end", at: 13 },
    { t: 14_000, type: "response_start", at: 14, data: { seconds: 1.0 } },
    { t: 14_000, type: "speech_start", at: 14 },
    { t: 18_000, type: "speech_end", at: 18 },
    { t: 18_600, type: "ai_audio_start", at: 18.6 },
    { t: 19_000, type: "ai_audio_end", at: 19.0 },
    { t: 19_800, type: "response_start", at: 19.8, data: { seconds: 0.8 } },
    { t: 19_800, type: "speech_start", at: 19.8 },
    { t: 26_000, type: "speech_end", at: 26 },
    // Live deltas carry their own spacing and can split a word: " Fr" + "idays".
    ...[" We", " cut", " Fr", "idays", " for", " forty", " people"].map((text, i) => ({ t: 15_000 + i * 1000, type: "user_transcript" as const, data: { text } })),
    { t: 27_000, type: "ai_audio_start", at: 27 },
    { t: 30_000, type: "ai_audio_end", at: 30 },
  ];

  it("a backchannel neither ends the answer nor starts a new one", () => {
    const a = answersFromLog(log);
    expect(a).toHaveLength(1);
    expect(a[0].responseSec).toBe(1.0);
    expect(a[0].speechSec).toBeCloseTo(4 + 6.2, 5);
  });

  it("counts words once over the joined text, not per piece", () => {
    expect(answersFromLog(log)[0].words).toBe(6);
  });

  it("measures pace over the whole answer, pauses included", () => {
    expect(answersFromLog(log)[0].spanSec).toBeCloseTo(12, 5);
  });

  it("a long AI turn is a real turn: the answer after it is a new answer", () => {
    const longTurn = log.map((e) => (e.type === "ai_audio_end" && e.at === 19.0 ? { ...e, at: 21.0, t: 21_000 } : e)).filter((e) => !(e.type === "response_start" && e.at === 19.8));
    const withNew: LogEvent[] = [...longTurn, { t: 22_000, type: "response_start" as const, at: 22, data: { seconds: 1.0 } }].sort((x, y) => x.t - y.t);
    expect(answersFromLog(withNew)).toHaveLength(2);
  });

  it("a short sound when the user wasn't mid-answer is still a turn", () => {
    const quiet: LogEvent[] = [
      { t: 0, type: "note", data: { round: "game" } },
      { t: 10_000, type: "ai_audio_start", at: 10 },
      { t: 10_800, type: "ai_audio_end", at: 10.8 },
      { t: 12_000, type: "response_start", at: 12, data: { seconds: 1.2 } },
    ];
    expect(answersFromLog(quiet)).toHaveLength(1);
  });
});

describe("what the voice said decides whether a short sound is a prompt", () => {
  // Game speed. The voice asks (10–13 s); the user answers 14–18 s; a short sound from the voice at 18.6–19.5 s; the user speaks again from 20.3 s.
  const base = (aiWords: { words: number; q: boolean } | null): LogEvent[] => {
    const events: LogEvent[] = [
      { t: 0, type: "note", data: { round: "game" } },
      { t: 10_000, type: "ai_audio_start", at: 10 },
      { t: 13_000, type: "ai_audio_end", at: 13 },
      { t: 14_000, type: "response_start", at: 14, data: { seconds: 1.0 } },
      { t: 14_000, type: "speech_start", at: 14 },
      { t: 18_000, type: "speech_end", at: 18 },
      { t: 18_600, type: "ai_audio_start", at: 18.6 },
      { t: 19_500, type: "ai_audio_end", at: 19.5 },
      { t: 20_300, type: "response_start", at: 20.3, data: { seconds: 0.8 } },
      { t: 20_300, type: "speech_start", at: 20.3 },
      { t: 26_000, type: "speech_end", at: 26 },
      // The first question's words arrived with it.
      { t: 10_200, type: "ai_transcript", data: { words: 9, q: true } },
    ];
    if (aiWords) events.push({ t: 18_500, type: "ai_transcript", data: aiWords });
    return events.sort((a, b) => a.t - b.t);
  };

  it('"Why that?" is a question: its answer is a new answer, with its own start', () => {
    const a = answersFromLog(base({ words: 2, q: true }));
    expect(a.map((x) => x.responseSec)).toEqual([1.0, 0.8]);
  });

  it('"Mm-hm" is not: the user carries on with the same answer', () => {
    const a = answersFromLog(base({ words: 1, q: false }));
    expect(a).toHaveLength(1);
    expect(a[0].speechSec).toBeCloseTo(4 + 5.7, 5);
  });

  it("four words or more is a turn even without a question mark", () => {
    expect(answersFromLog(base({ words: 5, q: false }))).toHaveLength(2);
  });

  it("a kind word after the user has finished isn't a question either: \"thanks\" is not an answer", () => {
    // The user finished at 18 s; the voice says "Nice." at 22–22.5 s; the user says "thanks" at 23 s.
    const events: LogEvent[] = [
      { t: 0, type: "note", data: { round: "game" } },
      { t: 10_000, type: "ai_audio_start", at: 10 },
      { t: 10_200, type: "ai_transcript", data: { words: 9, q: true } },
      { t: 13_000, type: "ai_audio_end", at: 13 },
      { t: 14_000, type: "response_start", at: 14, data: { seconds: 1.0 } },
      { t: 14_000, type: "speech_start", at: 14 },
      { t: 18_000, type: "speech_end", at: 18 },
      { t: 21_900, type: "ai_transcript", data: { words: 1, q: false } },
      { t: 22_000, type: "ai_audio_start", at: 22 },
      { t: 22_500, type: "ai_audio_end", at: 22.5 },
      { t: 23_000, type: "response_start", at: 23, data: { seconds: 0.5 } },
      { t: 23_000, type: "speech_start", at: 23 },
      { t: 23_600, type: "speech_end", at: 23.6 },
    ];
    expect(answersFromLog(events).map((x) => x.responseSec)).toEqual([1.0]);
  });
});

describe("a pause is not part of an answer", () => {
  it("clips the answer at the pause and ignores what is said while paused", () => {
    const events: LogEvent[] = [
      { t: 0, type: "note", data: { round: "game" } },
      { t: 10_000, type: "ai_audio_start", at: 10 },
      { t: 13_000, type: "ai_audio_end", at: 13 },
      { t: 14_000, type: "response_start", at: 14, data: { seconds: 1.0 } },
      { t: 14_000, type: "speech_start", at: 14 },
      { t: 24_000, type: "speech_end", at: 24 },
      { t: 20_000, type: "user_transcript", data: { text: Array(30).fill("word").join(" ") } },
      { t: 30_000, type: "note", data: { action: "pause" } },
      // Talking to a colleague while paused.
      { t: 44_000, type: "speech_start", at: 44 },
      { t: 44_000, type: "response_start", at: 44, data: { seconds: 31 } },
      { t: 54_000, type: "speech_end", at: 54 },
      { t: 50_000, type: "user_transcript", data: { text: "not part of the warm-up at all" } },
      { t: 60_000, type: "note", data: { action: "resume" } },
    ];
    const a = answersFromLog(events.sort((x, y) => x.t - y.t));
    expect(a).toHaveLength(1);
    expect(a[0].speechSec).toBeCloseTo(10, 5);
    expect(a[0].spanSec).toBeCloseTo(10, 5);
    expect(a[0].words).toBe(30);
  });
});
