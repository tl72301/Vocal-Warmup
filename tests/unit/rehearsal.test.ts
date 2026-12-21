import { describe, expect, it } from "vitest";
import { builtinBank } from "@/content/game";
import { roundInstruction } from "@/content/rounds";
import { GameSpeed, type GameStep, type Prompt } from "@/lib/game/game-speed";
import { bankInstructions } from "@/lib/plan/openai";
import type { QuestionBank } from "@/lib/plan/types";
import { DEFAULT_THRESHOLDS } from "@/lib/scoring/score";

/**
 * The user's turns go on rehearsal: their real first sentence, a question they
 * might actually hear, and their own points in Lock in, as many as they have.
 */

const asked = (steps: GameStep[]): Prompt[] => steps.flatMap((s) => (s.type === "ask" || s.type === "queue" ? [s.prompt] : []));

/** Game speed with answers that start after `start` seconds each (not fast, not slow). */
function sequence(bank: QuestionBank, answers = 3, start = 2.6): string[] {
  const g = new GameSpeed({ mode: "quick", bank, thresholds: DEFAULT_THRESHOLDS, sharpSec: null, openerWindow: null });
  const out = asked(g.start(0));
  let t = 5;
  for (let i = 0; i < answers; i++) {
    out.push(...asked(g.onResponse(start, t)));
    t += 25;
    out.push(...asked(g.tick({ now: t, userSpeaking: false, aiSpeaking: false, aiLastEnd: t - 1, progress: 0.5, roundProgress: 0.3, roundLeftSec: 60 })));
  }
  return out.map((p) => p.text);
}

describe("the general opener (no material)", () => {
  const bank = builtinBank("quick");
  it("asks for the first sentence they'll actually use, which needs no memory of the chat before it", () => {
    expect(bank.opener).toMatch(/first sentence you'll actually use when this starts/i);
  });

  it("nothing in the bank asks for the situation again (Loosen up already did) or repeats the opener", () => {
    for (const q of bank.questions) {
      expect(q.text).not.toMatch(/what's coming up|tell me about it|first (thing|sentence) you'll say/i);
    }
  });

  it("then a follow-up on it, a question they might hear, and one easy takeaway", () => {
    const [opener, followUp, first, second] = sequence(bank);
    expect(opener).toBe(bank.opener);
    // The voice makes the follow-up from their words; this one is for when nothing stands out.
    expect(followUp).toBe(bank.openerFollowUp);
    expect(first).toMatch(/likely to (ask|hear)/i);
    expect(second).toMatch(/remember/i);
  });

  it("no general question asks for a number: not every moment deals in them", () => {
    for (const q of bank.questions) for (const t of [q.text, ...q.followUps]) expect(t).not.toMatch(/\bnumber\b/i);
  });

  it("the other modes keep their own openers", () => {
    expect(builtinBank("interview").opener).toMatch(/tell me about yourself/i);
    expect(builtinBank("presentation").opener).toMatch(/opening/i);
    expect(builtinBank("exam").opener).toMatch(/main idea/i);
  });
});

describe("with notes: a grounded sequence", () => {
  // The shape the planner is asked for, for "I need to ask the team to move Friday's deadline back one week to finish testing."
  const bank: QuestionBank = {
    source: "material",
    context: "Asking the team to move Friday's deadline back a week to finish testing.",
    opener: "Start that conversation with the team.",
    questions: [
      { difficulty: "warmup", text: "Who needs to hear this first?", followUps: [] },
      { difficulty: "easy", text: "What can we still deliver by Friday?", followUps: ["What would that leave out?"] },
      { difficulty: "easy", text: "What's the one decision you need today?", followUps: ["Who makes it?"] },
      { difficulty: "medium", text: "What happens if we keep Friday?", followUps: [] },
      { difficulty: "hard", text: "Why didn't testing fit in the plan?", followUps: [] },
      { difficulty: "stretch", text: "What would make you agree to keep Friday?", followUps: [] },
    ],
    keyPoints: [],
  };

  it("opener, then what the team would ask, then the decision", () => {
    expect(sequence(bank).slice(0, 3)).toEqual(["Start that conversation with the team.", "What can we still deliver by Friday?", "What's the one decision you need today?"]);
  });

  it("the planner is asked for exactly that: their first words as the opener, then grounded questions, no invented details or coaching", () => {
    const t = bankInstructions("quick");
    expect(t).toMatch(/first thing they'll actually say/i);
    expect(t).toMatch(/Start that conversation with the team/);
    expect(t).toMatch(/What can we still deliver by Friday\?/);
    expect(t).toMatch(/What's the one decision you need today\?/);
    expect(t).toMatch(/do not invent/i);
    expect(t).toMatch(/only where the material deals in numbers/i);
    expect(t).toMatch(/no advice or coaching/i);
  });

  it("every mode's planner is told not to invent details or coach", () => {
    for (const m of ["interview", "exam", "presentation", "quick"]) {
      expect(bankInstructions(m)).toMatch(/do not invent/i);
      expect(bankInstructions(m)).toMatch(/no advice or coaching/i);
    }
  });
});

describe("Lock in asks for as many points as they have", () => {
  const lock = (points: string[], o: { sec?: number; only?: boolean } = {}) =>
    roundInstruction("quick", "lockin", { first: !!o.only, keyPoints: points, lockInSec: o.sec ?? 45, lockInOnly: o.only });

  it("no points typed: one idea, the one thing they want to land", () => {
    const t = lock([]);
    expect(t).toMatch(/the one thing/i);
    expect(t).not.toMatch(/three|two things/i);
  });

  it("one point: that one, and no waiting for more", () => {
    const t = lock(["The deadline moves a week"]);
    expect(t).toMatch(/the one point they wrote down/i);
    expect(t).toMatch(/The deadline moves a week/);
    expect(t).not.toMatch(/three|two/i);
  });

  it("two points: two", () => {
    const t = lock(["The deadline moves a week", "Testing needs it"]);
    expect(t).toMatch(/the two points they wrote down/i);
    expect(t).not.toMatch(/three/i);
  });

  it("three points: three, listed for hints, not read out first", () => {
    const t = lock(["A", "B", "C"]);
    expect(t).toMatch(/the three points they wrote down/i);
    expect(t).toMatch(/1\) A 2\) B 3\) C/);
    expect(t).toMatch(/Don't read them out first/);
  });

  it("reflects back only what they said, in one short sentence, and ends on the words the app listens for", () => {
    for (const n of [0, 1, 2, 3]) {
      const t = lock(["A", "B", "C"].slice(0, n));
      expect(t).toMatch(/only what they actually said/i);
      expect(t).toMatch(/one short sentence of at most fifteen words/i);
      // Several points are named, not retold: a real reflection on three ran fourteen seconds.
      if (n > 1) expect(t).toMatch(/Name each point in a couple of their own words; don't retell them/);
      else expect(t).not.toMatch(/Name each point/);
      // lib/session/wind-down.ts endsReady: the closing line follows a beat after these words.
      expect(t).toMatch(/end with the words "You're ready\."/);
      expect(t).toMatch(/Never say "ready" before that/);
    }
  });

  it("a 30-second Lock in has no second pass; a long one offers it only if there's time", () => {
    expect(lock(["A"], { sec: 30 })).not.toMatch(/once more/i);
    expect(lock([], { sec: 30 })).not.toMatch(/once more/i);
    expect(lock(["A", "B"], { sec: 120 })).toMatch(/only if there's clearly time left.*once more/i);
  });

  it("Lock in only: no greeting or introduction; the point is invited at once", () => {
    const t = lock([], { only: true, sec: 105 });
    expect(t).toMatch(/Say the one thing you want them to remember, just as you'll say it in the room\./);
    expect(t).not.toMatch(/introduce yourself|getting ready for|time to lock in/i);
    const withPoints = lock(["A", "B"], { only: true, sec: 105 });
    expect(withPoints).toMatch(/just as you'll say them in the room/);
    expect(withPoints).not.toMatch(/introduce yourself|getting ready for/i);
  });
});

describe("the greeting", () => {
  it("with nothing to go on, it asks what they're getting ready for", () => {
    const t = roundInstruction("presentation", "loosen", { first: true });
    expect(t).toMatch(/ask what they're getting ready for/);
  });

  it("when their material already says what's ahead, it doesn't ask them to repeat it: one easy question about it instead", () => {
    const t = roundInstruction("presentation", "loosen", { first: true, knowsWhatsAhead: true });
    expect(t).not.toMatch(/ask what they're getting ready for/);
    expect(t).toMatch(/one easy question about what's ahead/);
    expect(t).toMatch(/don't read it back/i);
  });

  it("only the first round greets", () => {
    expect(roundInstruction("presentation", "loosen", { first: false, knowsWhatsAhead: true })).not.toMatch(/Greet the user/);
  });
});
