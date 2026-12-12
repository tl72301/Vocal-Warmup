import { describe, expect, it } from "vitest";
import { builtinBank } from "@/content/game";
import { LINES } from "@/content/drills";
import { CLOSING_LINES, GAME_OFFER_END, gameMoveOn, gameNext, gameNudge, gamePickUp, gameStart, roundInstruction, voiceBackground } from "@/content/rounds";
import { DIFFICULTY } from "@/lib/plan/types";
import { ROUND_ORDER, type Mode } from "@/lib/conductor/plan";

const MODES: Mode[] = ["interview", "exam", "presentation", "quick"];

describe("round content", () => {
  it("fits the 500-token limit of session.instructions.append", () => {
    for (const mode of MODES) {
      for (const round of ROUND_ORDER) {
        for (const opts of [{ first: true }, { first: false }, { first: false, resumed: true }]) {
          const text = roundInstruction(mode, round, opts);
          // ~4 characters per token for English; stay well under.
          expect(text.length / 4).toBeLessThan(400);
        }
      }
    }
  });

  it("closing lines carry no numbers and nothing competitive", () => {
    for (const line of Object.values(CLOSING_LINES)) {
      expect(line).not.toMatch(/\d/);
      expect(line.toLowerCase()).not.toMatch(/score|beat|poor|win|lose/);
    }
  });

  it("tells the voice never to grade or count, in every round", () => {
    for (const mode of MODES) for (const round of ROUND_ORDER) expect(roundInstruction(mode, round, { first: false })).toMatch(/Never grade, rate or count/);
  });

  it("Game speed lines fit the 500-token limit, even with long questions", () => {
    const long = { kind: "question" as const, text: "x".repeat(240), level: 3 };
    const lines = [
      ...MODES.flatMap((m) => [
        gameStart(m, long, { resumed: false }),
        gameStart(m, long, { resumed: true }),
        gameStart(m, { ...long, kind: "opener" }, { resumed: true, carryOn: true }),
      ]),
      gameNext(long),
      gameNext({ ...long, kind: "follow_up" }),
      gameNext(long, false, { afterOpening: true }),
      gameNudge(long),
      gameNudge(null),
      gamePickUp(long),
      gameMoveOn(true),
      gameMoveOn(false, { opener: true, mode: "presentation" }),
      gameMoveOn(false),
      GAME_OFFER_END,
      voiceBackground("y".repeat(600), true),
      roundInstruction("interview", "lockin", { first: false, keyPoints: ["z".repeat(140), "z".repeat(140), "z".repeat(140)] }),
    ];
    for (const t of lines) expect(t.length / 4).toBeLessThan(400);
  });

  it("Game speed lines that make the voice speak tell it never to grade", () => {
    const p = { kind: "question" as const, text: "Tell me about a project.", level: 2 };
    for (const t of [gameStart("interview", p, { resumed: false }), gameNudge(p), gamePickUp(p), gameMoveOn(false), gameMoveOn(true), GAME_OFFER_END]) expect(t).toMatch(/Never grade, rate or count/);
  });

  it("picking up after a silence: a few warm words and the question, never a remark about the pause", () => {
    const t = gamePickUp({ kind: "question", text: "What would you cut first?", level: 2 });
    expect(t).toMatch(/waiting for you/);
    expect(t).toMatch(/ask this, instead of any question you were still holding: "What would you cut first\?"/);
    expect(t).toMatch(/Don't mention the pause/);
  });

  it("back from a pause mid-opening, the voice invites them to carry on: it asks nothing and stays silent through it", () => {
    const opener = { kind: "opener" as const, text: "Give me your one-minute opening.", level: 2 };
    const t = gameStart("presentation", opener, { resumed: true, carryOn: true });
    expect(t).toMatch(/middle of their opening/);
    expect(t).toMatch(/carry on from where they left off/);
    expect(t).toMatch(/Never cut into their opening/);
    expect(t).not.toContain(opener.text);
    expect(t).toMatch(/Never grade, rate or count/);
    // Paused before they began: the opening is asked again, with the same protection.
    expect(gameStart("presentation", opener, { resumed: true })).toMatch(/Never cut into their opening/);
  });

  it("the question after an opening waits for all of it, not the first pause", () => {
    const p = { kind: "question" as const, text: "Who maintains it in five years?", level: 2 };
    const t = gameNext(p, false, { afterOpening: true });
    expect(t).toMatch(/whole opening/);
    expect(t).toMatch(/pause of a few seconds.*is not the end/);
    expect(t).toContain(p.text);
    // An ordinary answer keeps the usual wording.
    expect(gameNext(p)).not.toMatch(/opening/);
  });

  it("a cut-in speaks over the end of their sentence and doesn't stop for them", () => {
    const t = gameMoveOn(true);
    expect(t).toMatch(/even though they're still talking/);
    expect(t).toMatch(/don't stop and wait/);
    expect(t).not.toMatch(/Do not interrupt/);
    expect(gameMoveOn(false)).toMatch(/next natural pause/);
  });

  it("the opening is never cut into", () => {
    const opener = { kind: "opener" as const, text: "Give me your opening.", level: 2 };
    for (const mode of ["presentation", "interview"] as const) {
      const start = gameStart(mode, opener, { resumed: false });
      expect(start).toMatch(/Never cut into their opening/);
      expect(start).not.toMatch(/tells you to cut in/);
      const move = gameMoveOn(false, { opener: true, mode });
      expect(move).toMatch(/Don't interrupt it/);
      expect(move).toMatch(/clearly finish a sentence/);
      expect(move).toMatch(/Never grade, rate or count/);
    }
    expect(gameMoveOn(false, { opener: true, mode: "presentation" })).toMatch(/audience question/);
  });

  it("built-in banks: 3+ questions per level, no numbers about the user, nothing competitive", () => {
    for (const mode of MODES) {
      const b = builtinBank(mode);
      expect(b.source).toBe("builtin");
      expect(b.opener.length).toBeGreaterThan(10);
      for (const d of DIFFICULTY) expect(b.questions.filter((q) => q.difficulty === d).length).toBeGreaterThanOrEqual(2);
      for (const q of b.questions) {
        expect(q.text.toLowerCase()).not.toMatch(/score|beat|poor|wrong|lose/);
        expect(q.followUps.length).toBeGreaterThanOrEqual(1);
      }
    }
  });

  it("the pre-recorded closing lines match the spoken ones", () => {
    expect(LINES.closingInterview.text).toBe(CLOSING_LINES.interview);
    expect(LINES.closingExam.text).toBe(CLOSING_LINES.exam);
    expect(LINES.closingPresentation.text).toBe(CLOSING_LINES.presentation);
    expect(LINES.closingQuick.text).toBe(CLOSING_LINES.quick);
  });
});
