import { describe, expect, it } from "vitest";
import { checkSession } from "@/lib/check/findings";
import { loggedDecisions } from "@/lib/check/replay";
import { factsOf, openingsOf } from "@/lib/check/session";
import { openingTruth, type SpeakerEvent } from "@/lib/check/truth";
import { inOpening, readOpening, type OpeningInput } from "@/lib/drills/opening";
import { answersFromLog, openerFromLog, scoreInputFromLog } from "@/lib/scoring/from-log";
import { scoreSession } from "@/lib/scoring/score";
import { buildLog, exported, talk, type LogSpec } from "./helpers/session-log";

type Sound = [start: number, end: number];
const span = ([start, end]: Sound) => ({ start, end });

/** One Game speed round that asks for an opening at 0; the partner's sounds are turns unless marked "mm". */
function read(o: { partner: (Sound | [number, number, "mm"])[]; user: Sound[]; timed?: boolean; active?: OpeningInput["active"]; until?: number }) {
  return readOpening({
    askedAt: 0,
    active: o.active ?? [{ start: 0, end: o.until ?? 300 }],
    user: o.user.map(span),
    partner: o.partner.map((p) => ({ start: p[0], end: p[1], prompt: p[2] !== "mm" })),
    timed: o.timed ?? true,
  });
}

describe("the opening, by its one definition", () => {
  it("runs from the first speech after the ask to the partner's next real turn, through an mm-hm", () => {
    const r = read({ partner: [[10, 13], [41, 41.4, "mm"], [86, 90]], user: [[14, 40], [41.5, 85]] });
    expect(r?.opening).toMatchObject({ from: 14, to: 85, endedBy: "partner", interruptions: [], paused: false });
    expect(r?.opening?.seconds).toBeCloseTo(71, 5);
    expect(r?.opening?.closing?.afterPauseSec).toBeCloseTo(1, 5);
  });

  it("ends at a silence too long to be a thinking pause", () => {
    const r = read({ partner: [[0, 2], [51, 53]], user: [[3, 30], [40, 50]] });
    expect(r?.opening).toMatchObject({ from: 3, to: 30, endedBy: "silence" });
  });

  it("is measured to the round's end when they're still going", () => {
    const r = read({ partner: [[0, 2]], user: [[3, 50]], until: 50 });
    expect(r?.opening).toMatchObject({ endedBy: "round" });
    expect(r?.opening?.seconds).toBeCloseTo(47, 5);
  });

  it("counts speech that starts over the ask's last word from the ask's end", () => {
    const r = read({ partner: [[0, 5], [72, 75]], user: [[4.5, 70]] });
    expect(r?.opening?.seconds).toBeCloseTo(65, 5);
  });

  it("a partner turn before they begin asks for it again", () => {
    const r = read({ partner: [[0, 3], [9, 12], [81, 84]], user: [[13, 80]] });
    expect(r?.askedBy).toBe(12);
    expect(r?.opening?.seconds).toBeCloseTo(67, 5);
  });

  it("speech that begins during the partner's second ask counts from that ask's end", () => {
    const r = read({ partner: [[0, 3], [5, 8], [61, 64]], user: [[6, 60]] });
    expect(r?.opening?.seconds).toBeCloseTo(52, 5);
  });

  it("with a target length, a question back or a false start isn't the opening: what comes after is", () => {
    const r = read({ partner: [[0, 3], [6, 8], [71, 74]], user: [[4, 5.5], [9, 70]] });
    expect(r?.falseStarts).toEqual([{ start: 4, end: 5.5 }]);
    expect(r?.opening).toMatchObject({ from: 9, to: 70 });
    // Both belong to the opening, not to the answers after it.
    expect(inOpening(r!, 4)).toBe(true);
    expect(inOpening(r!, 9)).toBe(true);
    expect(inOpening(r!, 76)).toBe(false);
  });

  it("with a target length, short replies all the way are answers: one is left out, the rest count, and there is no opening", () => {
    // Asked by 3 s; replies of four seconds each, the partner's turn after every one.
    const r = read({ partner: [[0, 3], [9, 11], [17, 19], [25, 27], [33, 35]], user: [[4, 8], [12, 16], [20, 24], [28, 32]] });
    expect(r?.opening).toBeNull();
    expect(r?.falseStarts).toEqual([{ start: 4, end: 8 }]);
    expect(inOpening(r!, 4)).toBe(true);
    for (const t of [12, 20, 28]) expect(inOpening(r!, t)).toBe(false);
    // The same when the round ends on a short reply, or a long silence follows one.
    const atEnd = read({ partner: [[0, 3], [9, 11]], user: [[4, 8], [12, 16]], until: 18 });
    expect(atEnd?.falseStarts).toEqual([{ start: 4, end: 8 }]);
    const silence = read({ partner: [[0, 3], [9, 11], [30, 32]], user: [[4, 8], [12, 16], [22.5, 28]] });
    expect(silence?.opening).toBeNull();
    expect(silence?.falseStarts).toEqual([{ start: 4, end: 8 }]);
  });

  it("a short reply and then the opening is still a false start and an opening, with answers after", () => {
    const r = read({ partner: [[0, 3], [9, 11], [31, 33], [40, 42]], user: [[4, 8], [12, 30], [34, 39]] });
    expect(r?.falseStarts).toEqual([{ start: 4, end: 8 }]);
    expect(r?.opening).toMatchObject({ from: 12, to: 30 });
    expect(inOpening(r!, 34)).toBe(false);
  });

  it("a cough doesn't use up the one false start: a question back after it still leads to the opening", () => {
    const r = read({ partner: [[0, 3], [5, 7], [10.5, 13], [61, 64]], user: [[3.5, 3.9], [8, 9.5], [14, 60]] });
    expect(r?.falseStarts).toEqual([{ start: 3.5, end: 3.9 }, { start: 8, end: 9.5 }]);
    expect(r?.opening).toMatchObject({ from: 14, to: 60 });
  });

  it("without a target length, a short line is an opening and a cough isn't", () => {
    expect(read({ timed: false, partner: [[0, 3], [9, 11]], user: [[4, 7.5]] })?.opening).toMatchObject({ from: 4, to: 7.5, endedBy: "partner" });
    const cough = read({ timed: false, partner: [[0, 3], [6, 8], [20, 22]], user: [[4, 4.4], [9, 18]] });
    expect(cough?.opening).toMatchObject({ from: 9, to: 18 });
  });

  it("a too-short opening at the round's end is unmeasured, not a wrong number", () => {
    const r = read({ partner: [[0, 2]], user: [[3, 6]], until: 20 });
    expect(r?.opening).toBeNull();
    expect(r?.falseStarts).toEqual([{ start: 3, end: 6 }]);
  });

  it("no ask, no opening", () => {
    expect(read({ partner: [], user: [[3, 30]] })).toBeNull();
  });

  describe("what carries an opening on", () => {
    it("a completed short opening followed by a question and a reply is a short opening, whatever its target", () => {
      // Interview (60–90 s): 17 s, then short replies to the partner's questions, all inside the first minute.
      const r = read({ partner: [[0, 3], [22.2, 25], [32, 34.5], [43, 45]], user: [[4, 21], [26, 31], [35.5, 42], [46, 52]] });
      expect(r?.opening).toMatchObject({ from: 4, to: 21, endedBy: "partner", interruptions: [] });
      expect(r?.opening?.seconds).toBeCloseTo(17, 5);
      expect(inOpening(r!, 26)).toBe(false);
    });

    it("they kept the floor: speech that began before the partner's turn ended and outlasted it", () => {
      // The partner spoke 1.6 s into a pause; they picked the opening up again before it had finished.
      const r = read({ timed: false, partner: [[0, 3.7], [13.2, 16.5], [31, 36]], user: [[5.3, 11.6], [15.8, 20.3], [21, 29.3]] });
      const o = r!.opening!;
      expect(o).toMatchObject({ from: 5.3, to: 29.3, endedBy: "partner" });
      expect(o.parts).toEqual([{ start: 5.3, end: 11.6 }, { start: 15.8, end: 29.3 }]);
      expect(o.seconds).toBeCloseTo(6.3 + 13.5, 5);
      expect(o.interruptions).toHaveLength(1);
      expect(o.interruptions[0].intoSec).toBeCloseTo(7.9, 5);
      expect(o.interruptions[0].afterPauseSec).toBeCloseTo(1.6, 5);
      expect(inOpening(r!, 15.8)).toBe(true);
    });

    it("the partner talked over them and they went on: one stretch, the turn noted", () => {
      const r = read({ partner: [[0, 3], [20, 22.5], [62, 65]], user: [[4, 60]] });
      const o = r!.opening!;
      expect(o.parts).toEqual([{ start: 4, end: 60 }]);
      expect(o.interruptions[0]).toMatchObject({ afterPauseSec: null });
    });

    it("the partner talked over the end of their sentence and they stopped: the opening ends there", () => {
      const r = read({ partner: [[0, 3], [20, 23], [50, 52]], user: [[4, 20.8], [24, 49]] });
      expect(r?.opening).toMatchObject({ from: 4, to: 20, endedBy: "partner", interruptions: [] });
      expect(r?.opening?.closing?.afterPauseSec).toBeNull();
    });

    it("a cough, a voice in the room or the partner's own echo during its turn is not carrying on", () => {
      // 0.3 s of sound mid-turn; a blip as the partner starts; two short sounds that end before it does.
      for (const noise of [[[21.5, 21.8]], [[20.1, 20.5]], [[20.6, 21.2], [21.6, 22.3]]] as Sound[][]) {
        const r = read({ partner: [[0, 3], [20, 23], [40, 42]], user: [[4, 18.5], ...noise, [24.2, 39]] });
        expect(r?.opening).toMatchObject({ from: 4, to: 18.5, endedBy: "partner", interruptions: [] });
      }
    });

    it("they talked through the partner's turn: the same opening, even when the partner's last word outlasted theirs", () => {
      // The partner began a question as they picked the opening up again, spoke all of it over them,
      // and its stray last word ended a moment after they did. Then a new question, and a reply.
      const r = read({ timed: false, partner: [[0, 4], [18.1, 20.9], [25.4, 30.9], [33, 34.7]], user: [[4.2, 17], [19.4, 24.3], [26.6, 30.8], [36.7, 41.7]] });
      const o = r!.opening!;
      expect(o).toMatchObject({ from: 4.2, to: 30.8, endedBy: "partner" });
      expect(o.parts).toEqual([{ start: 4.2, end: 17 }, { start: 19.4, end: 24.3 }, { start: 26.6, end: 30.8 }]);
      expect(o.interruptions).toHaveLength(2);
      expect(o.closing?.turn).toEqual({ start: 33, end: 34.7 });
      expect(inOpening(r!, 26.6)).toBe(true);
      expect(inOpening(r!, 36.7)).toBe(false);
    });

    it("trailing off under a short reply, or a few words during a long question, is not talking through it", () => {
      // A second and a half of their last words under a reply that is hardly longer.
      const trailing = read({ partner: [[0, 3], [20, 21.8], [40, 42]], user: [[4, 21.5], [23, 39]] });
      expect(trailing?.opening).toMatchObject({ from: 4, to: 20, endedBy: "partner", interruptions: [] });
      expect(inOpening(trailing!, 23)).toBe(false);
      // Two and a half seconds of sound inside a six-second question.
      const muttered = read({ partner: [[0, 3], [20, 26], [45, 47]], user: [[4, 18.5], [21, 23.5], [27.5, 44]] });
      expect(muttered?.opening).toMatchObject({ from: 4, to: 18.5, endedBy: "partner", interruptions: [] });
      expect(inOpening(muttered!, 27.5)).toBe(false);
    });

    it("a reply that starts as the partner's question ends is a reply, not a continuation", () => {
      const r = read({ partner: [[0, 3], [20, 23], [40, 42]], user: [[4, 18.5], [22.95, 39]] });
      expect(r?.opening).toMatchObject({ to: 18.5, interruptions: [] });
    });

    it("pauses of 1, 2.5 and 4 s with a partner that waits are one opening", () => {
      const r = read({ timed: false, partner: [[0, 3], [41.5, 44]], user: [[4, 10], [11, 18], [20.5, 28], [32, 40]] });
      expect(r?.opening).toMatchObject({ from: 4, to: 40, interruptions: [] });
      expect(r?.opening?.parts).toHaveLength(1);
      expect(r?.opening?.seconds).toBeCloseTo(36, 5);
    });

    it("an mm-hm in each of those pauses changes nothing; a new question in one ends it there", () => {
      const user: Sound[] = [[4, 10], [11, 18], [20.5, 28], [32, 40]];
      const mm = read({ timed: false, partner: [[0, 3], [10.3, 10.7, "mm"], [18.6, 19.1, "mm"], [29, 29.5, "mm"], [41.5, 44]], user });
      expect(mm?.opening).toMatchObject({ from: 4, to: 40, interruptions: [] });
      // The partner asked something 1.5 s into the 4 s pause and they waited for it to finish.
      const asked = read({ timed: false, partner: [[0, 3], [29.5, 31.5], [41.5, 44]], user });
      expect(asked?.opening).toMatchObject({ from: 4, to: 28, endedBy: "partner" });
      expect(asked?.opening?.closing?.afterPauseSec).toBeCloseTo(1.5, 5);
    });

    it("the Pause button mid-opening, carried on: both halves, without the pause or the welcome-back", () => {
      const active: OpeningInput["active"] = [{ start: 0, end: 21 }, { start: 24, end: 300, resume: "carry_on" }];
      const r = read({ active, partner: [[0, 5], [25, 27], [47, 50]], user: [[6, 20], [28, 45]] });
      const o = r!.opening!;
      expect(o).toMatchObject({ from: 6, to: 45, paused: true, endedBy: "partner" });
      expect(o.seconds).toBeCloseTo(14 + 17, 5);
      // Picked up again before the partner said anything: the same.
      const quick = read({ active, partner: [[0, 5], [44, 47]], user: [[6, 20], [24.5, 40]] });
      expect(quick?.opening?.seconds).toBeCloseTo(14 + 15.5, 5);
    });

    it("the Pause button mid-opening, then a new question: the opening ended at the pause", () => {
      const active: OpeningInput["active"] = [{ start: 0, end: 21 }, { start: 24, end: 300, resume: "moved_on" }];
      const r = read({ active, partner: [[0, 5], [25, 27], [47, 50]], user: [[6, 20], [28, 45]] });
      expect(r?.opening).toMatchObject({ from: 6, to: 20, endedBy: "pause" });
      expect(inOpening(r!, 28)).toBe(false);
    });

    it("paused before they began, asked again on resume", () => {
      const active: OpeningInput["active"] = [{ start: 0, end: 5 }, { start: 9, end: 300, resume: "asked_again" }];
      const r = read({ active, partner: [[0, 3], [9.5, 12], [80, 83]], user: [[13, 78]] });
      expect(r?.askedBy).toBe(12);
      expect(r?.opening?.seconds).toBeCloseTo(65, 5);
    });
  });
});

/** Game speed from 100 s: the ask, an opening, and what follows. */
function game(over: Partial<LogSpec> & Pick<LogSpec, "ai" | "user">): LogSpec {
  return {
    rounds: [["loosen", 0, 60], ["speed", 60, 40], ["game", 100, 150], ["lockin", 250, 45]],
    end: 300,
    ...over,
  };
}

describe("one opening for the score, the scorecard and the checker", () => {
  it("a 71-second opening and two replies: two scored answers everywhere, so no score", () => {
    const spec = game({
      mode: "interview",
      ai: [[101, 104, 9, false], [177, 180, 9, true], [197, 200, 8, true], [222, 224, 5, false]],
      user: [...talk(105, 176), ...talk(181.2, 196), ...talk(201.5, 220)],
      responses: [[105, 1], [181.2, 1.2], [201.5, 1.5]],
      steps: [
        [100, { step: "ask", kind: "opener", level: 2, openerMin: 60, openerMax: 90 }],
        [105, { step: "queue", kind: "question", level: 2 }],
        [181.2, { step: "queue", kind: "question", level: 2 }],
        [201.5, { step: "queue", kind: "question", level: 2 }],
      ],
    });
    const log = buildLog(spec);
    const answers = answersFromLog(log, undefined, "interview").filter((a) => a.round === "game");
    expect(answers.map((a) => !!a.opening)).toEqual([true, false, false]);
    const card = scoreSession(scoreInputFromLog("interview", log));
    expect(card.answersScored).toBe(2);
    expect(card.warmup).toBeNull();
    expect(openerFromLog(log, "interview")?.seconds).toBeCloseTo(71, 1);
    const r = checkSession(exported(log, spec));
    expect(r.asRan.find((x) => x.code === "few_answers")?.text).toMatch(/2 answers measured after the opening/);
    expect(r.notes.find((x) => x.code === "opening")?.text).toMatch(/your opening ran 71 s/);
  });

  it("a completed 17-second opening and short replies: 17 s on the scorecard and in the checker, the replies scored", () => {
    const spec = game({
      mode: "interview",
      ai: [[101, 104, 9, false], [123.2, 126, 9, true], [133, 135.5, 8, true], [144, 146, 7, true], [154, 156, 6, false]],
      user: [[105, 113, 20], [113.5, 122, 22], [127, 132, 14], [136.5, 143, 18], [147, 153, 16]],
      responses: [[105, 1], [127, 1], [136.5, 1], [147, 1]],
      steps: [
        [100, { step: "ask", kind: "opener", level: 2, openerMin: 60, openerMax: 90 }],
        [105, { step: "queue", kind: "question", level: 2 }],
        [127, { step: "queue", kind: "question", level: 2 }],
        [136.5, { step: "queue", kind: "question", level: 2 }],
        [147, { step: "queue", kind: "question", level: 2 }],
      ],
    });
    const log = buildLog(spec);
    expect(openerFromLog(log, "interview")?.seconds).toBeCloseTo(17, 1);
    const answers = answersFromLog(log, undefined, "interview").filter((a) => a.round === "game");
    expect(answers.map((a) => !!a.opening)).toEqual([true, false, false, false]);
    expect(scoreSession(scoreInputFromLog("interview", log)).answersScored).toBe(3);
    const r = checkSession(exported(log, spec));
    expect(r.notes.find((x) => x.code === "opening")?.text).toMatch(/your opening ran 17 s; the partner spoke 1\.2 s after you stopped/);
    // The partner's follow-ups after a short opening are follow-ups, not turns taken inside it.
    expect(r.notes.filter((x) => x.code === "partner_in_opening")).toEqual([]);
    expect(r.asRan.filter((x) => x.code === "few_answers")).toEqual([]);
  });

  it("short answers all through a round that asked for a long opening are scored, not all taken for false starts", () => {
    // An interview: asked for an opening of a minute or more, and every reply is a few seconds.
    const spec = game({
      mode: "interview",
      ai: [[101, 104, 9, false], [110.2, 112, 8, true], [118.2, 120, 8, true], [126.2, 128, 8, true], [134.2, 136, 8, true], [142.2, 144, 6, false]],
      user: [[105, 109, 12], [113, 117, 12], [121, 125, 12], [129, 133, 12], [137, 141, 12]],
      responses: [[105, 1], [113, 1], [121, 1], [129, 1], [137, 1]],
      steps: [
        [100, { step: "ask", kind: "opener", level: 2, openerMin: 60, openerMax: 90 }],
        [105, { step: "queue", kind: "question", level: 2 }],
        [113, { step: "queue", kind: "question", level: 2 }],
        [121, { step: "queue", kind: "question", level: 2 }],
        [129, { step: "queue", kind: "question", level: 2 }],
        [137, { step: "queue", kind: "question", level: 2 }],
      ],
    });
    const log = buildLog(spec);
    const answers = answersFromLog(log, undefined, "interview").filter((a) => a.round === "game");
    // The first reply stands in for the opening they didn't give; the other four are answers.
    expect(answers.map((a) => !!a.opening)).toEqual([true, false, false, false, false]);
    const card = scoreSession(scoreInputFromLog("interview", log));
    expect(card.answersScored).toBe(4);
    expect(card.warmup).not.toBeNull();
    // No opening is reported: none was given.
    expect(openerFromLog(log, "interview")).toBeNull();
    const r = checkSession(exported(log, spec));
    expect(r.asRan.filter((x) => x.code === "few_answers")).toEqual([]);
  });

  it("an opening carried on over the partner's early turn is one opening, never a scored answer", () => {
    // Shaped like a run with the live voice: the partner spoke 1.6 s into a pause, the speaker went on before it had finished.
    const spec = game({
      ai: [[101.7, 105.4, 13, false], [114.9, 118.2, 12, true], [132.7, 137.9, 16, false], [138.7, 141.2, 9, true], [163, 166, 8, true]],
      user: [[107, 107.9, 0], [108.5, 113.3, 27], [117.5, 122, 15], [122.7, 124.9, 10], [125.4, 128.2, 12], [128.9, 131, 14], [143, 147.2, 14], [147.9, 161, 40], [167.5, 172, 17]],
      responses: [[107.2, 1.63], [143.2, 1.88], [167.7, 1.54]],
      steps: [
        [100, { step: "ask", kind: "opener", level: 2 }],
        [107.2, { step: "queue", kind: "question", level: 2 }],
        [120.7, { step: "queue", kind: "question", level: 2 }],
        [143.2, { step: "queue", kind: "follow_up", level: 2 }],
        [167.7, { step: "queue", kind: "question", level: 2 }],
      ],
    });
    const log = buildLog(spec);
    const f = factsOf({ timeline: exported(log, spec).timeline });
    const [o] = openingsOf(exported(log, spec).timeline, f, "quick");
    expect(o.read.opening?.interruptions).toHaveLength(1);
    expect(o.read.opening?.to).toBeCloseTo(131, 1);
    const answers = answersFromLog(log, undefined, "quick").filter((a) => a.round === "game");
    expect(answers.map((a) => !!a.opening)).toEqual([true, false, false]);
    // Two answers after the opening: no score, and the checker says the same.
    expect(scoreSession(scoreInputFromLog("quick", log)).warmup).toBeNull();
    const r = checkSession(exported(log, spec));
    expect(r.asRan.find((x) => x.code === "few_answers")?.text).toMatch(/2 answers/);
    expect(r.notes.find((x) => x.code === "partner_in_opening")?.text).toMatch(/8 s into your opening \(after a 1\.6 s pause\) and you carried on/);
    // The checker's count is the score's count.
    const counted = loggedDecisions(exported(log, spec)).responses.filter((x) => !inOpening(o.read, f.sessionTime(x.onset))).length;
    expect(counted).toBe(answers.filter((a) => !a.opening).length);
  });

  it("an opening paused and carried on: the answer after the welcome-back is still the opening", () => {
    const spec = game({
      mode: "presentation",
      rounds: [["loosen", 0, 60], ["speed", 60, 40], ["game", 100, 150], ["game", 124, 130, true], ["lockin", 254, 45]],
      notes: [[121, { action: "pause" }], [124, { action: "resume" }]],
      ai: [[101, 105, 10, false], [125, 127, 6, false], [147, 150, 9, true], [165, 167, 6, true], [180, 182, 6, true], [196, 198, 5, false]],
      user: [[106, 120, 35], [128, 145, 40], [151, 163, 30], [168, 178, 25], [183, 194, 28]],
      responses: [[106, 1], [128, 1], [151, 1], [168, 1], [183, 1]],
      steps: [
        [100, { step: "ask", kind: "opener", level: 2, openerMin: 26, openerMax: 35 }],
        [106, { step: "queue", kind: "question", level: 2 }],
        [124, { step: "ask", kind: "opener", level: 2, carryOn: true }],
        [151, { step: "queue", kind: "question", level: 2 }],
        [168, { step: "queue", kind: "question", level: 2 }],
        [183, { step: "queue", kind: "question", level: 2 }],
      ],
      end: 304,
    });
    const log = buildLog(spec);
    const answers = answersFromLog(log, undefined, "presentation").filter((a) => a.round === "game");
    expect(answers.map((a) => !!a.opening)).toEqual([true, true, false, false, false]);
    expect(openerFromLog(log, "presentation")).toMatchObject({ window: [26, 35] });
    expect(openerFromLog(log, "presentation")?.seconds).toBeCloseTo(31, 1);
    expect(scoreSession(scoreInputFromLog("presentation", log)).answersScored).toBe(3);
    const r = checkSession(exported(log, spec));
    expect(r.notes.find((x) => x.code === "opening")?.text).toMatch(/your opening ran 31 s \(14 s before the pause and 17 s after it\)/);
  });

  it("measures the opening in real time when the audio clock runs slow", () => {
    const spec = game({
      mode: "interview",
      rate: 0.8,
      ai: [[101, 104, 9, false], [177, 180, 9, true]],
      user: [...talk(105, 176)],
      responses: [[105, 1]],
      steps: [[100, { step: "ask", kind: "opener", level: 2, openerMin: 60, openerMax: 90 }]],
    });
    expect(openerFromLog(buildLog(spec), "interview")?.seconds).toBeCloseTo(71, 1);
  });

  it("a round that asks a first question, not an opening, has none: every answer counts", () => {
    const spec = game({
      ai: [[101, 104, 9, true], [117, 119, 6, true], [131, 133, 6, true], [145, 147, 5, false]],
      user: [[105, 115, 25], [120, 129, 22], [134, 143, 24]],
      responses: [[105, 1], [120, 1], [134, 1]],
      steps: [[100, { step: "ask", kind: "question", level: 2 }]],
    });
    const log = buildLog(spec);
    expect(answersFromLog(log, undefined, "quick").filter((a) => a.round === "game" && a.opening)).toEqual([]);
    expect(scoreSession(scoreInputFromLog("quick", log)).answersScored).toBe(3);
    expect(openerFromLog(log, "quick")).toBeNull();
  });
});

describe("a protected opening against the speaker's own log", () => {
  /** The speaker's log on the page's clock (here: session time + 1000 s), with each clip of its opening. */
  const speakerLog = (clips: [number, number][], end: number): SpeakerEvent[] => [
    { t: 1000, what: "round", round: "loosen" },
    { t: 1060, what: "round", round: "speed" },
    { t: 1100.03, what: "round", round: "game" },
    { t: 1000 + clips[0][0] - 0.02, what: "say", why: "opening" },
    ...clips.flatMap(([a, b]) => [{ t: 1000 + a, what: "clip" }, { t: 1000 + b, what: "clipEnd" }]),
    { t: 1000 + end, what: "done" },
    { t: 1250.02, what: "round", round: "lockin" },
  ];
  const steps: LogSpec["steps"] = [[100, { step: "ask", kind: "opener", level: 2 }]];

  it("fails a partner turn taken in one of its pauses, and the continuation the session then took for an answer", () => {
    // The partner spoke 2.3 s into a 4 s pause, 8.8 s into the opening; the speaker let it finish, then went on.
    const spec = game({
      ai: [[101, 104, 12, false], [114.3, 116.5, 8, true], [134, 137, 9, true]],
      user: [[105.5, 112, 25], [116, 116.2, 0], [117.2, 131, 45]],
      responses: [[105.5, 1.5], [117.2, 0.7]],
      steps,
    });
    const s = exported(buildLog(spec), spec);
    const { scripted, findings } = openingTruth(s, speakerLog([[105.5, 112], [116.9, 131]], 131));
    expect(scripted?.from).toBeCloseTo(105.5, 1);
    expect(findings.map((x) => x.code)).toEqual(["early_partner_turn", "lost_continuation", "lost_continuation"]);
    expect(findings[0].text).toMatch(/took a turn of 2\.2 s, 8\.8 s into the scripted opening \(2\.3 s into one of its pauses\)/);
    // By its sounds alone the session looks fine: only the speaker knows it hadn't finished.
    expect(checkSession(s).today.filter((x) => x.severity === "problem")).toEqual([]);
  });

  it("fails competing speech when the speaker holds the floor; the opening itself is read whole", () => {
    const spec = game({
      ai: [[101, 104, 12, false], [113.5, 117, 12, true], [134, 137, 9, true]],
      user: [[105.5, 112, 25], [114.5, 131, 55]],
      responses: [[105.5, 1.5]],
      steps,
    });
    const s = exported(buildLog(spec), spec);
    const { findings } = openingTruth(s, speakerLog([[105.5, 112], [114.5, 131]], 131));
    expect(findings.map((x) => x.code)).toEqual(["early_partner_turn", "competing_speech"]);
    expect(findings[1].text).toMatch(/talked at once for 2\.5 s/);
  });

  it("passes a partner that waits through pauses of 1, 2.5 and 4 s", () => {
    const spec = game({
      ai: [[101, 104, 12, false], [138.2, 141, 9, true]],
      user: [[105, 111.5, 25], [112.5, 118.4, 20], [120.9, 126, 18], [130, 134.7, 16]],
      responses: [[105, 1]],
      steps,
    });
    const s = exported(buildLog(spec), spec);
    expect(openingTruth(s, speakerLog([[105, 111.5], [112.5, 118.4], [120.9, 126], [130, 134.7]], 134.7)).findings).toEqual([]);
  });

  it("passes a follow-up after a short opening that was really finished, and a reply to it", () => {
    const spec = game({
      ai: [[101, 104, 12, false], [111.5, 114, 9, true], [121.5, 124, 8, true]],
      user: [[105, 110, 18], [115.2, 120, 16]],
      responses: [[105, 1], [115.2, 1.2]],
      steps,
    });
    const s = exported(buildLog(spec), spec);
    const { scripted, findings } = openingTruth(s, speakerLog([[105, 110]], 110));
    expect(scripted?.to).toBeCloseTo(110, 1);
    expect(findings).toEqual([]);
  });

  it("an mm-hm in a pause is not a turn", () => {
    const spec = game({
      ai: [[101, 104, 12, false], [112.6, 113.1, 1, false], [133, 136, 9, true]],
      user: [[105.5, 112, 25], [116, 131, 50]],
      responses: [[105.5, 1.5]],
      steps,
    });
    const s = exported(buildLog(spec), spec);
    expect(openingTruth(s, speakerLog([[105.5, 112], [116, 131]], 131)).findings).toEqual([]);
  });
});
