import { describe, expect, it } from "vitest";
import { builtinBank } from "@/content/game";
import { OpenerTimer } from "@/lib/drills/opener";
import { ANSWER_WINDOW_SEC, CUT_IN_AFTER_SEC, FREEZE_SEC, GameSpeed, LAST_QUESTION_SEC, OPENER_GRACE_SEC, OPENER_MIN_SEC, HARD_LEVEL, LAND_MAX_LEVEL, STALL_SEC, START_LEVEL, UNTIMED_ANSWER_SEC, fastSec, type GameStep } from "@/lib/game/game-speed";
import { levelOf } from "@/lib/plan/types";
import { DEFAULT_THRESHOLDS } from "@/lib/scoring/score";

/** The scale these tests were written against (fast = 1.5 s, very slow = 3 s): they test the mechanism, not the defaults. */
const T = { ...DEFAULT_THRESHOLDS, tFast: 0.5, tSlow: 3.0 };
const make = (over: Partial<ConstructorParameters<typeof GameSpeed>[0]> = {}) =>
  new GameSpeed({ mode: "interview", bank: builtinBank("interview"), thresholds: T, sharpSec: null, openerWindow: [60, 90], ...over });
const tick = (g: GameSpeed, now: number, o: Partial<{ userSpeaking: boolean; aiSpeaking: boolean; aiLastEnd: number | null; progress: number; roundProgress: number; roundLeftSec: number }> = {}) =>
  g.tick({ now, userSpeaking: false, aiSpeaking: false, aiLastEnd: null, progress: 0.5, ...o });
const types = (s: GameStep[]) => s.map((x) => x.type);

describe("Game speed builds up, then lands", () => {
  const queued = (s: GameStep[]) => s.filter((x) => x.type === "queue").map((x) => (x as Extract<GameStep, { type: "queue" }>).prompt);
  /** Answer quickly until the engine is asking hard questions. */
  function climb(g: GameSpeed) {
    g.start(0);
    let t = 10;
    for (let i = 0; i < 12 && g.level < 5; i++) g.onResponse(0.8, (t += 20));
    return t;
  }

  it("follows every hard question with an easier one", () => {
    const g = make();
    let t = climb(g);
    let hardThenEasier = 0;
    let last = g.onResponse(0.8, (t += 20));
    for (let i = 0; i < 10; i++) {
      const before = queued(last)[0];
      last = g.onResponse(0.8, (t += 20));
      const after = queued(last)[0];
      if (before && after && before.kind !== "follow_up" && before.level >= HARD_LEVEL) {
        expect(after.level).toBeLessThan(before.level);
        hardThenEasier++;
      }
    }
    expect(hardThenEasier).toBeGreaterThan(0);
  });

  it("from two thirds of the round: back to familiar ground, nothing harder, no follow-ups", () => {
    const g = make();
    let t = climb(g);
    expect(g.level).toBe(5);
    const land = tick(g, (t += 1), { roundProgress: 0.7 });
    expect(land).toContainEqual({ type: "level", from: 5, to: LAND_MAX_LEVEL, why: "land" });
    for (let i = 0; i < 8; i++) {
      const s = g.onResponse(0.6, (t += 20));
      expect(s.some((x) => x.type === "level" && x.why === "fast")).toBe(false);
      for (const p of queued(s)) {
        expect(p.kind).toBe("question");
        expect(p.level).toBeLessThanOrEqual(LAND_MAX_LEVEL);
      }
    }
    expect(g.level).toBeLessThanOrEqual(LAND_MAX_LEVEL);
  });

  it("lands on the level they answered quickly at, not above it", () => {
    const g = make();
    g.start(0);
    // Quick only at level 2, slow after.
    g.onResponse(0.8, 10);
    g.onResponse(0.8, 30); // → 3
    g.onResponse(2.0, 50);
    tick(g, 51, { roundProgress: 0.8 });
    expect(g.level).toBeLessThanOrEqual(3);
    const next = queued(g.onResponse(2.0, 70))[0];
    expect(next.level).toBeLessThanOrEqual(3);
  });

  it("never repeats a question while new ones are left", () => {
    for (const speeds of [[0.8], [3.2], [0.8, 2.0, 3.4, 1.2], [1.0, 1.0, 4.0]]) {
      const g = make({ mode: "presentation", bank: builtinBank("presentation") });
      g.start(0);
      let t = 10;
      for (let i = 0; i < 18; i++) {
        tick(g, (t += 1), { roundProgress: i / 18 });
        g.onResponse(speeds[i % speeds.length], (t += 20));
      }
      const texts = g.asked.map((p) => p.text);
      expect(new Set(texts).size).toBe(texts.length);
    }
  });

  it("a fast session on the small Quick bank still lands on easy ground", () => {
    for (const speeds of [[0.6], [0.8, 1.0], [1.2, 3.4]]) {
      const g = make({ mode: "quick", bank: builtinBank("quick"), openerWindow: null });
      g.start(0);
      let t = 10;
      const late: number[] = [];
      for (let i = 0; i < 14; i++) {
        const rp = i / 14;
        tick(g, (t += 1), { roundProgress: rp });
        const s = g.onResponse(speeds[i % speeds.length], (t += 8));
        if (rp >= 2 / 3) for (const x of s) if (x.type === "queue") late.push(x.prompt.level);
      }
      expect(late.length).toBeGreaterThan(0);
      for (const l of late) expect(l).toBeLessThanOrEqual(LAND_MAX_LEVEL);
    }
  });

  it("swaps a hard question already handed to the voice when the landing begins", () => {
    const g = make();
    let t = climb(g);
    // The last response queued a prompt; make sure a hard one is waiting.
    let waiting = queued(g.onResponse(0.8, (t += 20)))[0];
    for (let i = 0; i < 6 && waiting.level <= LAND_MAX_LEVEL; i++) waiting = queued(g.onResponse(0.8, (t += 20)))[0];
    expect(waiting.level).toBeGreaterThan(LAND_MAX_LEVEL);
    const land = tick(g, (t += 1), { roundProgress: 0.7 });
    const swap = land.find((x) => x.type === "queue") as Extract<GameStep, { type: "queue" }> | undefined;
    expect(swap?.replace).toBe(true);
    expect(swap!.prompt.level).toBeLessThanOrEqual(LAND_MAX_LEVEL);
    expect(swap!.prompt.text).not.toBe(waiting.text);
  });

  it("doesn't call it a freeze right after a pause: only once the voice has spoken again", () => {
    const g = make();
    g.start(0);
    // The voice last stopped at 10 s; the user paused the session for a minute.
    expect(types(g.resume(70))).toEqual(["ask"]);
    expect(tick(g, 70.2, { aiLastEnd: 10 })).toEqual([]);
    expect(tick(g, 80, { aiLastEnd: 10 })).toEqual([]);
    // The welcome-back question ends at 74 s; five quiet seconds after that is a freeze.
    expect(types(tick(g, 79.5, { aiLastEnd: 74 }))).toContain("nudge");
  });

  it("with no quick answers at all, lands no higher than where it started", () => {
    const g = make();
    g.start(0);
    g.onResponse(2.0, 10);
    tick(g, 11, { roundProgress: 0.9 });
    expect(g.level).toBeLessThanOrEqual(START_LEVEL);
  });
});

describe("Game speed", () => {
  it("opens with the bank's opener at level 2", () => {
    const g = make();
    const s = g.start(0);
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ type: "ask", prompt: { kind: "opener", text: builtinBank("interview").opener } });
    expect(g.level).toBe(START_LEVEL);
  });

  it("fast means a start that would score 60+ on Speed (1.5 s on a 0.5–3 s scale, 2.2 s on the default 1–4 s)", () => {
    expect(fastSec(T)).toBeCloseTo(1.5, 5);
    expect(fastSec(DEFAULT_THRESHOLDS)).toBeCloseTo(2.2, 5);
  });

  it("two fast answers in a row raise the level; one alone does not", () => {
    const g = make();
    g.start(0);
    expect(types(g.onResponse(1.0, 10))).toEqual(["queue"]);
    expect(g.level).toBe(2);
    const s = g.onResponse(0.8, 40);
    expect(s[0]).toEqual({ type: "level", from: 2, to: 3, why: "fast" });
    expect(g.level).toBe(3);
  });

  it("a medium answer breaks the fast streak", () => {
    const g = make();
    g.start(0);
    g.onResponse(1.0, 10);
    g.onResponse(2.0, 20);
    g.onResponse(1.0, 30);
    expect(g.level).toBe(2);
  });

  it("one very slow answer lowers the level", () => {
    const g = make();
    g.start(0);
    const s = g.onResponse(3.2, 10);
    expect(s[0]).toEqual({ type: "level", from: 2, to: 1, why: "slow" });
    expect(g.level).toBe(1);
    // Never below 1.
    g.onResponse(4, 20);
    expect(g.level).toBe(1);
  });

  it("never goes above 5", () => {
    const g = make();
    g.start(0);
    for (let i = 0; i < 20; i++) g.onResponse(0.4, 10 + i * 10);
    expect(g.level).toBe(5);
  });

  it("queues the next prompt at the new level, without repeats", () => {
    const g = make();
    g.start(0);
    const seen = new Set<string>();
    for (let i = 0; i < 12; i++) {
      const s = g.onResponse(1.0, 10 + i * 10);
      const q = s.find((x) => x.type === "queue");
      expect(q).toBeTruthy();
      if (q?.type === "queue" && q.prompt.kind === "question") {
        expect(seen.has(q.prompt.text)).toBe(false);
        seen.add(q.prompt.text);
      }
    }
  });

  it("queued questions match the level when the bank has them", () => {
    const bank = builtinBank("exam");
    const g = make({ mode: "exam", bank, openerWindow: null });
    g.start(0);
    const s = g.onResponse(3.5, 10); // slow → level 1
    const q = s.find((x) => x.type === "queue");
    expect(q?.type === "queue" && bank.questions.find((b) => b.text === q.prompt.text)?.difficulty).toBe("warmup");
  });

  it("follows every second main question with its pre-planned follow-up", () => {
    const g = make();
    g.start(0);
    const kinds: string[] = [];
    for (let i = 0; i < 7; i++) {
      const q = g.onResponse(2.0, 10 + i * 30).find((x) => x.type === "queue");
      kinds.push(q?.type === "queue" ? q.prompt.kind : "?");
    }
    // Answer to the opener → Q, answer to Q1 → Q, answer to Q2 → follow-up, …
    expect(kinds).toEqual(["question", "question", "follow_up", "question", "question", "follow_up", "question"]);
  });

  it("skips the follow-up after a very slow answer and goes easier", () => {
    const g = make();
    g.start(0);
    g.onResponse(2.0, 10); // opener answered → Q1 queued
    g.onResponse(2.0, 40); // Q1 answered → Q2 queued
    const s = g.onResponse(3.5, 70); // Q2 answered slowly: no follow-up
    const q = s.find((x) => x.type === "queue");
    expect(q?.type === "queue" && q.prompt.kind).toBe("question");
  });

  it("nudges once after 5 s of silence, lowers the level and offers an easier prompt", () => {
    const g = make();
    g.start(0);
    g.onResponse(1.0, 10);
    g.onResponse(1.0, 30); // level 3
    expect(g.level).toBe(3);
    // The voice asks the next question and stops at t=60.
    expect(tick(g, 60 + FREEZE_SEC - 0.1, { aiLastEnd: 60 })).toEqual([]);
    const s = tick(g, 60 + FREEZE_SEC, { aiLastEnd: 60 });
    expect(types(s)).toEqual(["level", "nudge"]);
    expect(g.level).toBe(2);
    const n = s[1];
    expect(n.type === "nudge" && n.prompt && levelOf(builtinBank("interview").questions.find((q) => q.text === n.prompt!.text)!.difficulty)).toBeLessThanOrEqual(2);
    // Only once for this silence.
    expect(tick(g, 70, { aiLastEnd: 60 })).toEqual([]);
  });

  it("no nudge when the user spoke after the voice stopped", () => {
    const g = make();
    g.start(0);
    tick(g, 61, { aiLastEnd: 60, userSpeaking: true });
    expect(tick(g, 67, { aiLastEnd: 60 })).toEqual([]);
  });

  it("no nudge for voice audio from before the round", () => {
    const g = make();
    g.start(100);
    expect(tick(g, 106, { aiLastEnd: 98 })).toEqual([]);
  });

  it("moves on at the next pause when an answer runs past its window, then cuts in if they keep going", () => {
    const g = make();
    g.start(0);
    g.onResponse(2.0, 10); // answering the opener now? No: the queued Q1 becomes current on the next response.
    const w = ANSWER_WINDOW_SEC.interview[g.level - 1];
    g.onResponse(2.0, 100); // now answering Q1
    expect(tick(g, 100 + w - 1, { userSpeaking: true })).toEqual([]);
    expect(tick(g, 100 + w, { userSpeaking: true })).toEqual([{ type: "move_on", cutIn: false }]);
    expect(tick(g, 100 + w + CUT_IN_AFTER_SEC - 1, { userSpeaking: true })).toEqual([]);
    // No pause came: the voice steps in now.
    expect(tick(g, 100 + w + CUT_IN_AFTER_SEC, { userSpeaking: true })).toEqual([{ type: "move_on", cutIn: true }]);
    // Once per answer.
    expect(tick(g, 100 + w + CUT_IN_AFTER_SEC + 20, { userSpeaking: true })).toEqual([]);
    // The next answer gets its own window.
    g.onResponse(1.0, 200);
    expect(tick(g, 200 + ANSWER_WINDOW_SEC.interview[g.level - 1], { userSpeaking: true })).toEqual([{ type: "move_on", cutIn: false }]);
  });

  it("times an answer by the level of the question it answers, not the level its quick start earned", () => {
    const g = make();
    g.start(0);
    g.onResponse(1.0, 10);
    // A second quick start: the next question will be harder, but this answer is to a level-2 one.
    expect(g.onResponse(1.0, 100)[0]).toEqual({ type: "level", from: 2, to: 3, why: "fast" });
    const [w2, w3] = [ANSWER_WINDOW_SEC.interview[1], ANSWER_WINDOW_SEC.interview[2]];
    expect(w3).toBeLessThan(w2);
    expect(tick(g, 100 + w3, { userSpeaking: true })).toEqual([]);
    expect(tick(g, 100 + w2, { userSpeaking: true })).toEqual([{ type: "move_on", cutIn: false }]);
  });

  it("no cut-in once the voice has taken the floor at a pause, or they've stopped", () => {
    const g = make();
    g.start(0);
    g.onResponse(2.0, 10);
    g.onResponse(2.0, 100);
    const w = ANSWER_WINDOW_SEC.interview[g.level - 1];
    expect(types(tick(g, 100 + w, { userSpeaking: true }))).toEqual(["move_on"]);
    // The voice moved on at their pause and is talking (they say a word over it).
    expect(tick(g, 100 + w + CUT_IN_AFTER_SEC, { userSpeaking: true, aiSpeaking: true })).toEqual([]);
    // They stopped: nothing to cut into.
    expect(tick(g, 100 + w + CUT_IN_AFTER_SEC + 5, {})).toEqual([]);
  });

  it("the opening is never cut into: only one far past its window gets a move-on at a pause", () => {
    for (const mode of ["presentation", "interview"] as const) {
      const g = make({ mode, bank: builtinBank(mode), openerWindow: mode === "presentation" ? [51, 69] : [60, 90] });
      const top = mode === "presentation" ? 69 : 90;
      g.start(0);
      expect(g.answeringOpener).toBe(true);
      // The first response is the answer to the opener (nothing was queued yet).
      g.onResponse(1.2, 5);
      const steps: { t: number; cutIn: boolean }[] = [];
      for (let t = 5; t <= 5 + top + OPENER_GRACE_SEC + 60; t += 0.5) for (const x of tick(g, t, { userSpeaking: true })) if (x.type === "move_on") steps.push({ t: t - 5, cutIn: x.cutIn });
      // Past the window, and then some, before anything; and then only the gentle move-on at a pause.
      expect(steps).toEqual([{ t: top + OPENER_GRACE_SEC, cutIn: false }]);
      g.onResponse(1.0, 300);
      expect(g.answeringOpener).toBe(false);
    }
  });

  it("two real openings: a 30-second target, 36–37 seconds spoken, nothing cuts in", () => {
    // The second opened at 141.4 s and was cut into at 174.8 s (33.4 s in) by the old rule, 80% of the way through.
    for (const onset of [151.7, 141.4]) {
      const g = make({ mode: "presentation", bank: builtinBank("presentation"), openerWindow: [26, 35] });
      g.start(onset - 10);
      g.onResponse(1.8, onset);
      const moves: number[] = [];
      for (let t = onset; t <= onset + 40; t += 0.1) if (tick(g, t, { userSpeaking: true }).some((x) => x.type === "move_on")) moves.push(t - onset);
      expect(moves).toEqual([]);
    }
  });

  /** Every move-on from `from` to `to` while they keep talking (a short breath every 6 s), as seconds after `from`. */
  function talk(g: GameSpeed, from: number, to: number) {
    const steps: { t: number; cutIn: boolean }[] = [];
    for (let t = from; t <= to; t += 0.1) {
      const breath = (t - from) % 6 > 5.6;
      for (const x of tick(g, t, { userSpeaking: !breath })) if (x.type === "move_on") steps.push({ t: Math.round((t - from) * 10) / 10, cutIn: x.cutIn });
    }
    return steps;
  }

  it("an opening the voice cut short keeps its protection: the rest of it is never cut into", () => {
    // A real session: a 7-second start to a one-minute pitch, a 4-second pause, and the voice asked a
    // question. The pitch carried on for 34 s and was cut into near its last line.
    const g = make({ mode: "quick", bank: builtinBank("quick"), openerWindow: null });
    g.start(177.3);
    g.onResponse(1.4, 184.7); // the opening starts
    tick(g, 191.4, { userSpeaking: true });
    g.onResponse(1.45, 202.5, 195.4); // the voice spoke at 195.4; they carry on with the pitch
    expect(g.answeringOpener).toBe(true);
    const steps = talk(g, 202.5, 270);
    expect(steps.filter((x) => x.cutIn)).toEqual([]);
    // Only the opening's own gentle move-on, long after the pitch ended (237 s), timed from where it began.
    for (const x of steps) expect(202.5 + x.t).toBeGreaterThanOrEqual(184.7 + ANSWER_WINDOW_SEC.quick[g.level - 1] + 30 + OPENER_GRACE_SEC - 0.1);
  });

  it("the same holds with a target length: the voice speaking before its lower bound doesn't end the opening", () => {
    const g = make({ mode: "presentation", bank: builtinBank("presentation"), openerWindow: [26, 35] });
    g.start(0);
    g.onResponse(1.5, 5);
    g.onResponse(1.5, 22, 17); // the voice spoke 12 s in
    expect(g.answeringOpener).toBe(true);
    // Nothing until the top of the window plus the grace, counted from the opening's start; never a cut-in.
    const steps = talk(g, 22, 90);
    expect(steps).toHaveLength(1);
    expect(steps[0].cutIn).toBe(false);
    expect(22 + steps[0].t).toBeCloseTo(5 + 35 + OPENER_GRACE_SEC, 0);
  });

  it("an opening that had a fair run ends there: a long answer after it is moved on, then cut into", () => {
    for (const [mode, window] of [["quick", null], ["presentation", [26, 35]]] as const) {
      const g = make({ mode, bank: builtinBank(mode), openerWindow: window ? [...window] : null });
      g.start(0);
      g.onResponse(1.5, 5);
      const voiceAt = 5 + (window ? window[0] : OPENER_MIN_SEC) + 2;
      g.onResponse(1.5, voiceAt + 6, voiceAt);
      expect(g.answeringOpener).toBe(false);
      const steps = talk(g, voiceAt + 6, voiceAt + 70);
      expect(steps.map((x) => x.cutIn)).toEqual([false, true]);
      expect(steps[1].t).toBeLessThan(45);
    }
  });

  it("the carried opening ends with the next voice turn after a fair run", () => {
    const g = make({ mode: "quick", bank: builtinBank("quick"), openerWindow: null });
    g.start(0);
    g.onResponse(1.5, 5);
    g.onResponse(1.5, 15, 10); // cut short at 5 s
    expect(g.answeringOpener).toBe(true);
    g.onResponse(1.5, 60, 55); // the voice asked again, 50 s after the opening began
    expect(g.answeringOpener).toBe(false);
    // Without the voice turn's start, its end stands in (here 13.5 s in: still cut short).
    const h = make({ mode: "quick", bank: builtinBank("quick"), openerWindow: null });
    h.start(0);
    h.onResponse(1.5, 5);
    h.onResponse(1.5, 20);
    expect(h.answeringOpener).toBe(true);
  });

  it("a real round: a 32-second opening, then a 39-second answer that runs into the round's last stretch is left to finish", () => {
    // Speech as measured in a real session (seconds); the round ran 171.1–276.1 and wound down at 264.2.
    const g = make({ mode: "quick", bank: builtinBank("quick"), openerWindow: null });
    const progress = (t: number) => (t - 171.1) / 105;
    const left = (t: number) => 276.1 - t;
    const speaking = (spans: [number, number][], t: number) => spans.some(([a, b]) => t >= a && t < b);
    g.start(171.1);
    g.onResponse(2.3, 180.0, 172.8); // the opening, after the voice asked for it
    const opening: [number, number][] = [[180.0, 182.9], [183.2, 190.8], [191.6, 198.4], [199.4, 206.2], [206.6, 209.7], [210.3, 212.0]];
    for (let t = 180; t < 213.8; t += 0.1) expect(tick(g, t, { userSpeaking: speaking(opening, t), roundProgress: progress(t), roundLeftSec: left(t) })).toEqual([]);
    for (let t = 213.8; t < 223.4; t += 0.1) tick(g, t, { aiSpeaking: true, roundProgress: progress(t), roundLeftSec: left(t) });
    g.onResponse(1.1, 224.5, 213.8); // the voice's question came 34 s after the opening began: a fair run
    expect(g.answeringOpener).toBe(false);
    const answer: [number, number][] = [[224.5, 227.0], [227.2, 231.4], [231.5, 254.1], [254.7, 263.2]];
    const steps: { t: number; cutIn: boolean }[] = [];
    for (let t = 224.5; t < 264.2; t += 0.1)
      for (const x of tick(g, t, { userSpeaking: speaking(answer, t), roundProgress: progress(t), roundLeftSec: left(t) })) if (x.type === "move_on") steps.push({ t, cutIn: x.cutIn });
    // Its window ran out 22 s before the end: too late for another question, so no move-on and no cut-in.
    expect(224.5 + ANSWER_WINDOW_SEC.quick[1]).toBeGreaterThan(276.1 - LAST_QUESTION_SEC);
    expect(steps).toEqual([]);
  });

  it("no move-on in the round's last 30 s, and so no cut-in: another question wouldn't fit", () => {
    // A real round: the first answer after the opening began at +50 s of 80 left; its window (30 s) ran out with 26 s to go.
    const g = make({ mode: "quick", bank: builtinBank("quick"), openerWindow: null });
    const end = 106;
    g.start(0);
    g.onResponse(1.7, 9);
    for (let t = 9; t < 42; t += 0.1) tick(g, t, { userSpeaking: true, roundLeftSec: end - t });
    for (let t = 46.3; t < 49.2; t += 0.1) tick(g, t, { aiSpeaking: true, roundLeftSec: end - t });
    g.onResponse(0.85, 50.3, 46.3);
    const steps: GameStep[] = [];
    for (let t = 50.3; t < 98.2; t += 0.1) steps.push(...tick(g, t, { userSpeaking: true, roundLeftSec: end - t }));
    expect(steps.filter((x) => x.type === "move_on")).toEqual([]);
    // The same answer with time to spare: moved on at its window, then cut into 8 s later.
    const h = make({ mode: "quick", bank: builtinBank("quick"), openerWindow: null });
    h.start(0);
    h.onResponse(1.7, 9);
    for (let t = 9; t < 42; t += 0.1) tick(h, t, { userSpeaking: true, roundLeftSec: 200 - t });
    for (let t = 46.3; t < 49.2; t += 0.1) tick(h, t, { aiSpeaking: true, roundLeftSec: 200 - t });
    h.onResponse(0.85, 50.3, 46.3);
    const later: { t: number; cutIn: boolean }[] = [];
    for (let t = 50.3; t < 98.2; t += 0.1) for (const x of tick(h, t, { userSpeaking: true, roundLeftSec: 200 - t })) if (x.type === "move_on") later.push({ t, cutIn: x.cutIn });
    expect(later.map((x) => x.cutIn)).toEqual([false, true]);
    expect(later[1].t - later[0].t).toBeCloseTo(CUT_IN_AFTER_SEC, 0);
  });

  it("a move-on given just in time is still followed by its cut-in", () => {
    const g = make({ mode: "quick", bank: builtinBank("quick"), openerWindow: null });
    g.start(0);
    g.onResponse(1.7, 9);
    for (let t = 9; t < 42; t += 0.1) tick(g, t, { userSpeaking: true });
    for (let t = 46.3; t < 49.2; t += 0.1) tick(g, t, { aiSpeaking: true });
    g.onResponse(2.5, 50);
    const w = ANSWER_WINDOW_SEC.quick[g.level - 1];
    const end = 50 + w + LAST_QUESTION_SEC + 0.5;
    const steps: { t: number; cutIn: boolean }[] = [];
    for (let t = 50; t < end - 12; t += 0.1) for (const x of tick(g, t, { userSpeaking: true, roundLeftSec: end - t })) if (x.type === "move_on") steps.push({ t, cutIn: x.cutIn });
    expect(steps.map((x) => x.cutIn)).toEqual([false, true]);
    expect(end - steps[1].t).toBeGreaterThanOrEqual(LAST_QUESTION_SEC - CUT_IN_AFTER_SEC - 0.5);
  });

  it("a long answer to a question (not the opening) is moved on, then cut into, well before the old 50 s window", () => {
    const g = make({ mode: "presentation", bank: builtinBank("presentation"), openerWindow: [26, 35] });
    g.start(139.3);
    g.onResponse(2.07, 151.7);
    tick(g, 188, { userSpeaking: false });
    // An answer at the starting level that keeps going without a pause.
    g.onResponse(2.2, 198.7);
    const steps: { t: number; cutIn: boolean }[] = [];
    for (let t = 199; t <= 250; t += 0.1) for (const x of tick(g, t, { userSpeaking: true })) if (x.type === "move_on") steps.push({ t: t - 198.7, cutIn: x.cutIn });
    expect(steps.map((x) => x.cutIn)).toEqual([false, true]);
    expect(steps[1].t).toBeLessThan(40);
  });

  it("answer windows are short enough for game speed and never grow with the level", () => {
    for (const [mode, w] of Object.entries(ANSWER_WINDOW_SEC)) {
      expect(w).toHaveLength(5);
      for (let i = 1; i < w.length; i++) expect(w[i]).toBeLessThanOrEqual(w[i - 1]);
      // The starting level: short answers, with a little more room for interview answers.
      expect(w[START_LEVEL - 1]).toBeLessThanOrEqual(mode === "interview" ? 45 : 30);
    }
  });

  it("no move-on while the user is quiet (the voice has the floor)", () => {
    const g = make();
    g.start(0);
    g.onResponse(2.0, 10);
    g.onResponse(2.0, 20);
    expect(tick(g, 200, { userSpeaking: false })).toEqual([]);
  });

  it("offers to end early only with a baseline, two sharp answers and 70% elapsed", () => {
    const noBaseline = make();
    noBaseline.start(0);
    noBaseline.onResponse(0.5, 10);
    noBaseline.onResponse(0.5, 20);
    expect(types(tick(noBaseline, 21, { progress: 0.9 }))).not.toContain("offer_end");

    const g = make({ sharpSec: 0.9 });
    g.start(0);
    g.onResponse(0.8, 10);
    g.onResponse(0.7, 20);
    expect(types(tick(g, 21, { progress: 0.69 }))).not.toContain("offer_end");
    expect(types(tick(g, 22, { progress: 0.7 }))).toContain("offer_end");
    expect(g.offeredEnd).toBe(true);
    expect(types(tick(g, 23, { progress: 0.8 }))).not.toContain("offer_end");
  });

  it("a slower answer resets the sharp streak", () => {
    const g = make({ sharpSec: 0.9 });
    g.start(0);
    g.onResponse(0.8, 10);
    g.onResponse(1.5, 20);
    g.onResponse(0.8, 30);
    expect(types(tick(g, 31, { progress: 0.9 }))).not.toContain("offer_end");
  });

  it("resume asks a fresh question at the current level", () => {
    const g = make({ mode: "quick", bank: builtinBank("quick"), openerWindow: null });
    g.start(0);
    // The opening, then the voice's next question after it had a fair run.
    g.onResponse(1.5, 8);
    for (let t = 8; t < 40; t += 0.1) tick(g, t, { userSpeaking: true });
    for (let t = 41; t < 44; t += 0.1) tick(g, t, { aiSpeaking: true });
    const s = g.resume(50);
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ type: "ask", resumed: true, prompt: { kind: "question" } });
    expect(g.answeringOpener).toBe(false);
  });

  it("a pause before the opening began asks for it again", () => {
    const g = make();
    g.start(0);
    tick(g, 3, { aiSpeaking: true });
    const s = g.resume(20);
    expect(s).toEqual([{ type: "ask", resumed: true, prompt: expect.objectContaining({ kind: "opener" }) }]);
  });

  it("a pause mid-opening: on resume they carry on with it, still protected, timed without the pause", () => {
    // A real session: the opening began 9 s in, Pause at 23.5 s, Resume at 26.2 s, and they went on until 42 s.
    const g = make({ mode: "quick", bank: builtinBank("quick"), openerWindow: null });
    g.start(0);
    for (let t = 2; t < 7.4; t += 0.1) tick(g, t, { aiSpeaking: true });
    const first = g.onResponse(1.7, 8.9, 2);
    const next = first.find((x) => x.type === "queue")!;
    for (let t = 8.9; t < 23.5; t += 0.1) tick(g, t, { userSpeaking: true });
    const s = g.resume(26.2);
    expect(s).toEqual([
      { type: "ask", resumed: true, carryOn: true, prompt: expect.objectContaining({ kind: "opener" }) },
      // The next question again, for a voice that may be new.
      next,
    ]);
    expect(g.answeringOpener).toBe(true);
    // The voice welcomes them back; they carry on: the rest of the opening, not an answer to the next question.
    for (let t = 27; t < 28.5; t += 0.1) tick(g, t, { aiSpeaking: true });
    expect(g.onResponse(0.8, 29.3, 27)).toEqual([]);
    expect(g.answeringOpener).toBe(true);
    // Never cut into; a move-on only far past an opening's window (no target: the longest answer window + 30 s), at a pause.
    const steps: GameStep[] = [];
    for (let t = 29.3; t < 42; t += 0.1) steps.push(...tick(g, t, { userSpeaking: true }));
    expect(steps).toEqual([]);
    // Then the voice asks the next question and they answer it: a normal answer, timed by its own window.
    for (let t = 46.3; t < 49.2; t += 0.1) tick(g, t, { aiSpeaking: true });
    const answer = g.onResponse(0.85, 50.3, 46.3);
    expect(answer.some((x) => x.type === "queue")).toBe(true);
    expect(g.answeringOpener).toBe(false);
  });

  it("a pause mid-opening, picked up again before the voice spoke: its next turn is the question", () => {
    const g = make({ mode: "quick", bank: builtinBank("quick"), openerWindow: null });
    g.start(0);
    g.onResponse(1.7, 8.9, 2);
    for (let t = 8.9; t < 23.5; t += 0.1) tick(g, t, { userSpeaking: true });
    g.resume(26.2);
    // They went straight on; the voice said nothing until they finished.
    for (let t = 27.2; t < 41.8; t += 0.1) tick(g, t, { userSpeaking: true });
    for (let t = 46.3; t < 49.2; t += 0.1) tick(g, t, { aiSpeaking: true });
    expect(g.onResponse(0.85, 50.3, 46.3).some((x) => x.type === "queue")).toBe(true);
    expect(g.answeringOpener).toBe(false);
  });

  it("an opening resumed long after it began isn't moved on as soon as it resumes: the pause doesn't count", () => {
    const g = make({ mode: "quick", bank: builtinBank("quick"), openerWindow: null });
    g.start(0);
    g.onResponse(1.7, 8.9, 2);
    for (let t = 8.9; t < 30; t += 0.1) tick(g, t, { userSpeaking: true });
    // A long pause: two minutes.
    g.resume(150);
    for (let t = 151; t < 152; t += 0.1) tick(g, t, { aiSpeaking: true });
    g.onResponse(1, 153, 151);
    const steps: GameStep[] = [];
    for (let t = 153; t < 190; t += 0.1) steps.push(...tick(g, t, { userSpeaking: true }));
    expect(steps).toEqual([]);
  });

  it("recycles the bank instead of running dry", () => {
    const g = make({ mode: "quick", bank: builtinBank("quick"), openerWindow: null });
    g.start(0);
    for (let i = 0; i < 40; i++) {
      const q = g.onResponse(2.0, i * 10).find((x) => x.type === "queue");
      expect(q?.type === "queue" && q.prompt.text.length).toBeGreaterThan(0);
    }
  });

  it("is deterministic", () => {
    const run = () => {
      const g = make();
      const out: GameStep[] = [...g.start(0)];
      [1, 0.9, 3.5, 1.2, 0.6, 0.7, 2.5].forEach((s, i) => out.push(...g.onResponse(s, 10 + i * 20)));
      out.push(...tick(g, 200, { aiLastEnd: 190 }));
      return JSON.stringify(out);
    };
    expect(run()).toBe(run());
  });
});

describe("Game speed keeps the conversation going", () => {
  type Queue = Extract<GameStep, { type: "queue" }>;
  type PickUp = Extract<GameStep, { type: "pick_up" }>;
  /** Ticks every 0.1 s from `from` up to (not including) `to`; returns every step. */
  const run = (g: GameSpeed, from: number, to: number, o: Parameters<typeof tick>[2] = {}) => {
    const out: GameStep[] = [];
    for (let t = from; t < to - 1e-9; t += 0.1) out.push(...tick(g, Math.round(t * 10) / 10, o));
    return out;
  };
  /** Past the opening: the opening had a fair run, the voice asked the first question, they answered it (measured) from t=100. */
  function pastOpening() {
    const g = make();
    g.start(0);
    g.onResponse(2.0, 10);
    run(g, 10, 80, { userSpeaking: true });
    run(g, 82, 86, { aiSpeaking: true });
    const first = g.onResponse(2.0, 100).find((x) => x.type === "queue") as Queue;
    return { g, first };
  }

  it("an answer that began over the voice's last words still gets its next question, and its own window", () => {
    const { g, first } = pastOpening();
    run(g, 100, 108, { userSpeaking: true });
    // The voice asks the next question; they start answering before its last word is out, so nothing is measured.
    run(g, 110, 114, { aiSpeaking: true });
    expect(run(g, 114, 114 + UNTIMED_ANSWER_SEC - 0.1, { userSpeaking: true })).toEqual([]);
    const s = run(g, 114 + UNTIMED_ANSWER_SEC - 0.1, 117, { userSpeaking: true });
    expect(types(s)).toEqual(["queue"]);
    expect((s[0] as Queue).prompt.text).not.toBe(first.prompt.text);
    expect((s[0] as Queue).replace).toBeFalsy();
    // Their answer is timed from where it began, not from the answer before it.
    const w = ANSWER_WINDOW_SEC.interview[g.level - 1];
    expect(run(g, 117, 114 + w - 0.2, { userSpeaking: true })).toEqual([]);
    expect(types(run(g, 114 + w - 0.2, 114 + w + 0.5, { userSpeaking: true }))).toEqual(["move_on"]);
  });

  it("a word or two over the voice is not an answer", () => {
    const { g } = pastOpening();
    run(g, 100, 108, { userSpeaking: true });
    run(g, 110, 114, { aiSpeaking: true });
    expect(run(g, 114, 115, { userSpeaking: true })).toEqual([]);
    expect(run(g, 115, 117, {})).toEqual([]);
  });

  it("carrying on after an 'mm-hm' is the same answer: no second question", () => {
    const { g } = pastOpening();
    run(g, 100, 108, { userSpeaking: true });
    run(g, 108.5, 109, { aiSpeaking: true });
    expect(run(g, 109, 115, { userSpeaking: true })).toEqual([]);
  });

  it("while a move-on waits for a pause, a try by the voice that they talk over is the same long answer: the cut-in still comes", () => {
    const { g } = pastOpening();
    const w = ANSWER_WINDOW_SEC.interview[g.level - 1];
    expect(types(run(g, 100, 100 + w + 0.1, { userSpeaking: true }))).toEqual(["move_on"]);
    // The voice starts twice and gives way each time (half a second, a quarter).
    run(g, 100 + w + 2, 100 + w + 2.6, { userSpeaking: true, aiSpeaking: true });
    run(g, 100 + w + 2.6, 100 + w + 3.6, { userSpeaking: true });
    run(g, 100 + w + 3.6, 100 + w + 3.9, { userSpeaking: true, aiSpeaking: true });
    const s = run(g, 100 + w + 3.9, 100 + w + CUT_IN_AFTER_SEC + 0.5, { userSpeaking: true });
    expect(s).toEqual([{ type: "move_on", cutIn: true }]);
    // The cut-in is the voice's turn: what they say after it is their next answer.
    run(g, 100 + w + 9.5, 100 + w + 12, { userSpeaking: true, aiSpeaking: true });
    expect(types(run(g, 100 + w + 12, 100 + w + 15, { userSpeaking: true }))).toEqual(["queue"]);
  });

  it("once the voice has moved on with a whole turn, the answer before it is over: no cut-in into the next one", () => {
    const { g } = pastOpening();
    const w = ANSWER_WINDOW_SEC.interview[g.level - 1];
    expect(types(run(g, 100, 100 + w + 0.1, { userSpeaking: true }))).toEqual(["move_on"]);
    // They pause; the voice thanks them and asks the next question; they begin before its last word is out.
    run(g, 100 + w + 2, 100 + w + 6, { aiSpeaking: true });
    const s = run(g, 100 + w + 6, 100 + w + 20, { userSpeaking: true });
    expect(types(s)).toEqual(["queue"]);
  });

  it("an opening that began over the voice's last words is still their opening", () => {
    const g = make();
    g.start(0);
    run(g, 0.5, 5, { aiSpeaking: true });
    // Nothing was measured (they began before the voice finished asking), but the question after it is handed over.
    const s = run(g, 5, 10, { userSpeaking: true });
    expect(types(s)).toEqual(["queue"]);
    expect(g.answeringOpener).toBe(true);
    // A long pause in it is theirs: nobody is told to speak.
    run(g, 10, 30, { userSpeaking: true });
    expect(run(g, 30, 40, {})).toEqual([]);
    // And it is never cut into.
    expect(run(g, 40, 100, { userSpeaking: true })).toEqual([]);
  });

  it("four seconds of quiet after their answer: the voice is told to ask the question it was given", () => {
    const { g, first } = pastOpening();
    run(g, 100, 106, { userSpeaking: true });
    expect(run(g, 106, 105.9 + STALL_SEC - 0.1, {})).toEqual([]);
    const s = run(g, 105.9 + STALL_SEC - 0.1, 105.9 + STALL_SEC + 0.3, {});
    expect(s).toEqual([{ type: "pick_up", prompt: first.prompt }]);
    // Once for this silence.
    expect(run(g, 111, 120, {})).toEqual([]);
  });

  it("quiet after a short reply the app never measured: a new question, not the one the voice already asked", () => {
    const { g, first } = pastOpening();
    run(g, 100, 108, { userSpeaking: true });
    run(g, 110, 114, { aiSpeaking: true });
    // "Yes, in 2019.": over the voice's last word, and too short to be taken as an answer on its own.
    run(g, 114, 115.5, { userSpeaking: true });
    const s = run(g, 115.5, 121, {});
    expect(types(s)).toEqual(["pick_up"]);
    expect((s[0] as PickUp).prompt.text).not.toBe(first.prompt.text);
    expect(g.asked.at(-1)).toEqual((s[0] as PickUp).prompt);
    // What they say next is an answer to it, with its own window.
    run(g, 122, 125, { aiSpeaking: true });
    const next = g.onResponse(1.0, 126).find((x) => x.type === "queue") as Queue;
    expect(next.prompt.text).not.toBe((s[0] as PickUp).prompt.text);
  });

  it("a sound or a word and then quiet is left alone", () => {
    const { g } = pastOpening();
    run(g, 100, 108, { userSpeaking: true });
    run(g, 110, 114, { aiSpeaking: true });
    run(g, 114.5, 115, { userSpeaking: true });
    expect(run(g, 115, 119.9, {})).toEqual([]);
  });

  it("a pause in their opening is never picked up", () => {
    const g = make();
    g.start(0);
    run(g, 0.5, 5, { aiSpeaking: true });
    g.onResponse(1.0, 6);
    run(g, 6, 20, { userSpeaking: true });
    expect(run(g, 20, 30, {})).toEqual([]);
  });

  it("no pick-up right after a pause: what they said before it is old news", () => {
    const { g } = pastOpening();
    run(g, 100, 106, { userSpeaking: true });
    // Paused at 107 (ticks stop), resumed at 140: the voice is asked a fresh question.
    expect(types(g.resume(140))).toEqual(["ask"]);
    expect(run(g, 140, 141, {})).toEqual([]);
  });
});

describe("opener timer", () => {
  it("measures from the first speech after the prompt to the AI's next real turn", () => {
    const t = new OpenerTimer();
    t.arm();
    expect(t.onEvent("ai_audio_start", 10)).toBeNull();
    expect(t.onEvent("ai_audio_end", 13)).toBeNull(); // prompt ends
    t.onEvent("speech_start", 14);
    t.onEvent("speech_end", 40);
    t.onEvent("ai_audio_start", 41); // a backchannel
    expect(t.onEvent("ai_audio_end", 41.4)).toBeNull();
    t.onEvent("speech_start", 41.5);
    t.onEvent("speech_end", 85);
    t.onEvent("ai_audio_start", 86);
    expect(t.onEvent("ai_audio_end", 90)).toBeCloseTo(71, 5);
  });

  it("ends at a long pause", () => {
    const t = new OpenerTimer();
    t.arm();
    t.onEvent("ai_audio_start", 0);
    t.onEvent("ai_audio_end", 2);
    t.onEvent("speech_start", 3);
    t.onEvent("speech_end", 30);
    t.onEvent("speech_start", 40); // 10 s later: a new thought
    t.onEvent("speech_end", 50);
    t.onEvent("ai_audio_start", 51);
    expect(t.onEvent("ai_audio_end", 53)).toBeCloseTo(27, 5);
  });

  it("flushes at the round end while the user is still talking", () => {
    const t = new OpenerTimer();
    t.arm();
    t.onEvent("ai_audio_start", 0);
    t.onEvent("ai_audio_end", 2);
    t.onEvent("speech_start", 3);
    expect(t.flush(50)).toBeCloseTo(47, 5);
    expect(t.flush(60)).toBeNull();
  });

  it("counts speech that starts over the prompt's tail from the prompt's end", () => {
    const t = new OpenerTimer();
    t.arm();
    t.onEvent("ai_audio_start", 0);
    t.onEvent("speech_start", 4.5);
    t.onEvent("ai_audio_end", 5);
    t.onEvent("speech_end", 70);
    t.onEvent("ai_audio_start", 72);
    expect(t.onEvent("ai_audio_end", 75)).toBeCloseTo(65, 5);
  });

  it("a voice turn before the user begins becomes the prompt (no lost opener)", () => {
    const t = new OpenerTimer();
    t.arm();
    t.onEvent("ai_audio_start", 0);
    t.onEvent("ai_audio_end", 3);
    // Nothing from the user; the voice nudges.
    t.onEvent("ai_audio_start", 9);
    expect(t.onEvent("ai_audio_end", 12)).toBeNull();
    t.onEvent("speech_start", 13);
    t.onEvent("speech_end", 80);
    t.onEvent("ai_audio_start", 81);
    expect(t.onEvent("ai_audio_end", 84)).toBeCloseTo(67, 5);
  });

  it("speech that begins during the voice's next turn waits for the turn after", () => {
    const t = new OpenerTimer();
    t.arm();
    t.onEvent("ai_audio_start", 0);
    t.onEvent("ai_audio_end", 3);
    t.onEvent("ai_audio_start", 5);
    t.onEvent("speech_start", 6); // starts over the voice
    expect(t.onEvent("ai_audio_end", 8)).toBeNull();
    t.onEvent("speech_end", 60);
    t.onEvent("ai_audio_start", 61);
    expect(t.onEvent("ai_audio_end", 64)).toBeCloseTo(52, 5);
  });

  it("doesn't lock on a question back or a false start: the opening is what comes after", () => {
    const t = new OpenerTimer();
    t.arm();
    t.onEvent("ai_audio_start", 0);
    t.onEvent("ai_audio_end", 3);
    t.onEvent("speech_start", 4); // "Professionally, or in general?"
    t.onEvent("speech_end", 5.5);
    t.onEvent("ai_audio_start", 6);
    expect(t.onEvent("ai_audio_end", 8)).toBeNull(); // the voice replies: still no opening
    t.onEvent("speech_start", 9);
    t.onEvent("speech_end", 70);
    t.onEvent("ai_audio_start", 71);
    expect(t.onEvent("ai_audio_end", 74)).toBeCloseTo(61, 5);
    expect(t.span).toEqual({ start: 9, end: 70 });
  });

  it("leaves a too-short opening unmeasured at the round's end, rather than report a fragment", () => {
    const t = new OpenerTimer();
    t.arm();
    t.onEvent("ai_audio_start", 0);
    t.onEvent("ai_audio_end", 2);
    t.onEvent("speech_start", 3);
    t.onEvent("speech_end", 6);
    expect(t.flush(20)).toBeNull();
  });

  it("carries an opening across a pause: the voice's welcome-back isn't its end", () => {
    const t = new OpenerTimer();
    t.arm();
    t.onEvent("ai_audio_start", 0);
    t.onEvent("ai_audio_end", 5);
    t.onEvent("speech_start", 6);
    t.onEvent("speech_end", 20);
    // Paused, resumed: the voice says welcome back, and they go on.
    t.carryOn();
    t.onEvent("ai_audio_start", 25);
    expect(t.onEvent("ai_audio_end", 27)).toBeNull();
    t.onEvent("speech_start", 28);
    t.onEvent("speech_end", 45);
    t.onEvent("ai_audio_start", 47);
    // 14 s before the pause and 17 s after it: the pause and the welcome-back don't count.
    expect(t.onEvent("ai_audio_end", 50)).toBeCloseTo(31, 5);
  });

  it("an opening picked up again before the voice spoke ends at the voice's next turn", () => {
    const t = new OpenerTimer();
    t.arm();
    t.onEvent("ai_audio_start", 0);
    t.onEvent("ai_audio_end", 5);
    t.onEvent("speech_start", 6);
    t.onEvent("speech_end", 20);
    t.carryOn();
    t.onEvent("speech_start", 24);
    t.onEvent("speech_end", 40);
    t.onEvent("ai_audio_start", 44);
    expect(t.onEvent("ai_audio_end", 47)).toBeCloseTo(30, 5);
  });

  it("does nothing until armed", () => {
    const t = new OpenerTimer();
    expect(t.onEvent("ai_audio_end", 2)).toBeNull();
    expect(t.flush(10)).toBeNull();
  });
});

describe("lock-in transcript", () => {
  it("joins GPT-Live deltas after the last Lock in start, and nothing before", async () => {
    const { lockInTranscript } = await import("@/lib/scoring/from-log");
    const log = [
      { t: 1, type: "user_transcript" as const, data: { text: "earlier talk" } },
      { t: 2, type: "note" as const, data: { round: "lockin", index: 3 } },
      { t: 3, type: "user_transcript" as const, data: { text: " I put" } },
      { t: 4, type: "user_transcript" as const, data: { text: " patients first" } },
      { t: 5, type: "user_transcript" as const, data: { text: "," } },
      { t: 6, type: "user_transcript" as const, data: { text: " always." } },
    ];
    expect(lockInTranscript(log)).toBe("I put patients first, always.");
  });

  it("joins turn transcripts with spaces, and is empty without Lock in", async () => {
    const { lockInTranscript } = await import("@/lib/scoring/from-log");
    expect(lockInTranscript([{ t: 1, type: "note", data: { round: "lockin" } }, { t: 2, type: "user_transcript", data: { text: "One." } }, { t: 3, type: "user_transcript", data: { text: "Two." } }])).toBe("One. Two.");
    expect(lockInTranscript([{ t: 1, type: "user_transcript", data: { text: "hi" } }])).toBe("");
  });
});
