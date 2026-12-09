import { describe, expect, it } from "vitest";
import { MIN_MATERIAL_CHARS, hasMaterial, materialState } from "@/lib/plan/client";
import { MAX_FAILED_IN_A_ROW, ProofRunner, type ProofIo } from "@/lib/proof/runner";
import { averageChange } from "@/lib/proof/digit-span";
import { SCORE_VERSION, isComplete, missingParts, scoreSession, type Answer, type Scorecard } from "@/lib/scoring/score";
import { bestOf, scoreHidden, visibleNow, type StoredSession } from "@/lib/store/db";

/**
 * Regressions for fixed defects, one block each.
 */

describe("short material: Home says when the topic is too short to be used", () => {
  it("blank (or only spaces) is 'none': general questions, nothing to warn about", () => {
    expect(materialState("")).toBe("none");
    expect(materialState("   \n ")).toBe("none");
    expect(materialState(undefined)).toBe("none");
  });
  it("a meaningful topic under the minimum is 'short', and the session would use the built-in bank", () => {
    const topic = "Asking my boss for a raise";
    expect(topic.length).toBeLessThan(MIN_MATERIAL_CHARS);
    expect(materialState(topic)).toBe("short");
    expect(hasMaterial(topic)).toBe(false);
  });
  it("exactly the minimum (after trimming) is enough, and the same threshold decides the bank", () => {
    const exact = "x".repeat(MIN_MATERIAL_CHARS);
    expect(materialState(exact)).toBe("enough");
    expect(hasMaterial(exact)).toBe(true);
    expect(materialState(`  ${"x".repeat(MIN_MATERIAL_CHARS - 1)}  `)).toBe("short");
  });
});

describe("number check during an outage: a failed transcription is not a miss", () => {
  const backwards = (d: number[]) => [...d].reverse().join(" ");
  /** A fake world: a clock that moves as things play, and transcription that can fail on chosen trials. */
  async function runCheck(answer: (digits: number[], trial: number) => string | Error, deadline = 160) {
    let t = 100;
    let heard: number[] = [];
    let trial = 0;
    const failures: number[] = [];
    const io: ProofIo = {
      now: () => t,
      play: async (id) => {
        t += id.includes("intro") || id.includes("again") ? 5 : 0.8;
      },
      playSequence: async (ids, gap) => {
        heard = ids.map((id) => Number(id.replace("digit-", "")));
        t += ids.length * gap;
      },
      record: async (maxSec) => {
        t += Math.min(maxSec, 1 + heard.length * 0.7);
        return new Blob(["x"]);
      },
      transcribe: async () => {
        t += 1.2;
        const a = answer(heard, trial++);
        if (a instanceof Error) throw a;
        return a;
      },
    };
    const result = await new ProofRunner(io, { which: "after", seed: 7, onState: () => {}, onFailed: (f) => failures.push(f.len) }).run(deadline);
    return { result, failures, elapsed: t - 100 };
  }

  it("every transcription failing: unavailable (null), no misses recorded, stopped early", async () => {
    const { result, failures, elapsed } = await runCheck(() => new Error("transcription failed (503)"));
    expect(result.span).toBeNull();
    expect(result.trials).toEqual([]);
    expect(result.failed).toBe(MAX_FAILED_IN_A_ROW);
    expect(failures).toEqual([3, 3]);
    expect(elapsed).toBeLessThan(30);
    // An unavailable "after" never pairs with a valid "before" in History's averages.
    expect(averageChange([{ before: 3, after: result.span }])).toBeNull();
  });

  it("one failure, then the staircase ends on the user's own answers: measured, the failed trial isn't counted", async () => {
    const { result, failures } = await runCheck((d, i) => (i === 0 ? new Error("network") : d.length >= 4 ? "one two" : backwards(d)));
    expect(failures).toEqual([3]);
    expect(result.failed).toBe(1);
    // The failed length-3 trial comes again with new digits; it is not one of the two misses.
    expect(result.trials.map((x) => `${x.len}${x.correct ? "y" : "n"}`)).toEqual(["3y", "4n", "4n"]);
    expect(result.span).toBe(3);
  });

  it("failures that cost the check its time (cut off by the deadline, not by two misses): unavailable", async () => {
    // Right every time it can be read, but every second answer is lost: the clock runs out mid-climb.
    const { result } = await runCheck((d, i) => (i % 2 === 1 ? new Error("timeout") : backwards(d)), 100 + 40);
    expect(result.trials.length).toBeGreaterThan(0);
    expect(result.trials.every((x) => x.correct)).toBe(true);
    expect(result.failed).toBeGreaterThan(0);
    expect(result.span).toBeNull();
  });

  it("genuine wrong answers are still misses (no outage inferred from them)", async () => {
    const { result, failures } = await runCheck(() => "seven");
    expect(result.failed).toBe(0);
    expect(failures).toEqual([]);
    expect(result.trials.map((x) => x.correct)).toEqual([false, false]);
    expect(result.span).toBe(0);
  });

  it("silence (an empty transcript) is a miss, not an outage", async () => {
    const { result } = await runCheck(() => "");
    expect(result.failed).toBe(0);
    expect(result.span).toBe(0);
  });

  it("never runs past the round's deadline, failures included", async () => {
    const { elapsed } = await runCheck((d, i) => (i % 3 === 2 ? new Error("x") : backwards(d)), 100 + 45);
    expect(elapsed).toBeLessThanOrEqual(45 + 0.01);
  });
});

const answer = (sec: number): Answer => ({ round: "game", responseSec: sec, words: 15, speechSec: 6, spanSec: 6, longPauses: 0 });
const stored = (card: Scorecard, over: Partial<StoredSession> = {}): StoredSession => ({
  id: `s-${Math.random()}`,
  v: SCORE_VERSION,
  mode: "exam",
  lengthMin: 10,
  startedAt: 1,
  endedAt: 2,
  plannedSec: 600,
  ranSec: 600,
  reason: "time",
  scorecard: card,
  thresholds: {} as StoredSession["thresholds"],
  sprints: [],
  log: [],
  ...over,
});

describe("partial scores and personal bests", () => {
  const answers = [answer(1), answer(1), answer(1)];
  const withZeroSprint = scoreSession({ mode: "exam", answers, sprints: [{ category: "rivers", count: 0, durationSec: 30 }], opener: null });
  const recallMissing = scoreSession({ mode: "exam", answers, sprints: [], opener: null });

  it("reproduces the reported case: the same answers score 50 with a sprint naming nothing, 100 with Recall unmeasured", () => {
    // The formula is unchanged: re-normalizing over what was measured is deliberate.
    expect(withZeroSprint.warmup).toBe(50);
    expect(recallMissing.warmup).toBe(100);
  });

  it("says which weighted part is missing; the opener (weight 0) is never 'missing'", () => {
    expect(missingParts("exam", recallMissing)).toEqual(["recall"]);
    expect(missingParts("exam", withZeroSprint)).toEqual([]);
    expect(isComplete("exam", withZeroSprint)).toBe(true);
    expect(isComplete("exam", recallMissing)).toBe(false);
  });

  it("only complete scores count toward the best; the partial one is kept with its raw score", () => {
    const list = [stored(withZeroSprint), stored(recallMissing)];
    expect(bestOf(list)).toBe(50);
    expect(list[1].scorecard.warmup).toBe(100);
    expect(bestOf([stored(recallMissing)])).toBeNull();
  });

  it("older scoring and rest sessions still don't count", () => {
    expect(bestOf([stored(withZeroSprint, { v: 1 }), stored(withZeroSprint, { kind: "rest" })])).toBeNull();
  });
});

describe("save the score for later: routine screens don't give it away", () => {
  const now = 1_000_000;
  const card = scoreSession({ mode: "exam", answers: [answer(1), answer(1), answer(1)], sprints: [{ category: "rivers", count: 15, durationSec: 30 }], opener: null });

  it("hidden while the event is ahead, with the setting on and no 'Show it now'", () => {
    expect(scoreHidden({ eventStartsAtMs: now + 60_000 }, true, now)).toBe(true);
    expect(scoreHidden({ eventStartsAtMs: now + 60_000, scoreShown: true }, true, now)).toBe(false);
    expect(scoreHidden({ eventStartsAtMs: now + 60_000 }, false, now)).toBe(false);
    expect(scoreHidden({ eventStartsAtMs: now }, true, now)).toBe(false);
    expect(scoreHidden({ eventStartsAtMs: null }, true, now)).toBe(false);
  });

  it("sessions saved before the event time was stored stay visible", () => {
    expect(scoreHidden({}, true, now)).toBe(false);
  });

  it("a hidden score is left out of the best; earlier visible scores still count", () => {
    const earlier = stored({ ...card, warmup: 61 }, { eventStartsAtMs: now - 3_600_000 });
    const hidden = stored({ ...card, warmup: 93 }, { eventStartsAtMs: now + 600_000 });
    expect(bestOf([earlier, hidden], visibleNow(true, now))).toBe(61);
    expect(bestOf([earlier, hidden], visibleNow(false, now))).toBe(93);
    expect(bestOf([earlier, { ...hidden, scoreShown: true }], visibleNow(true, now))).toBe(93);
  });
});
