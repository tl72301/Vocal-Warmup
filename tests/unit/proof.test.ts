import { describe, expect, it } from "vitest";
import { MAX_LEN, START_LEN, Staircase, averageChange, isReverse, makeDigits, parseDigits, trialSec } from "@/lib/proof/digit-span";

function seeded(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("backward digit span", () => {
  it("makes strings with no repeats in a row and no runs of three", () => {
    const rnd = seeded(11);
    for (let i = 0; i < 400; i++) {
      const len = 3 + (i % 7);
      const d = makeDigits(len, rnd);
      expect(d).toHaveLength(len);
      for (let k = 1; k < d.length; k++) expect(d[k]).not.toBe(d[k - 1]);
      for (let k = 2; k < d.length; k++) {
        const up = d[k] - d[k - 1] === 1 && d[k - 1] - d[k - 2] === 1;
        const down = d[k] - d[k - 1] === -1 && d[k - 1] - d[k - 2] === -1;
        expect(up || down).toBe(false);
      }
    }
  });

  it("is the same string for the same seed, and a new one for a new seed", () => {
    expect(makeDigits(6, seeded(5))).toEqual(makeDigits(6, seeded(5)));
    expect(makeDigits(6, seeded(5))).not.toEqual(makeDigits(6, seeded(6)));
  });

  it("reads digits however they were transcribed", () => {
    expect(parseDigits("7 3 9")).toEqual([7, 3, 9]);
    expect(parseDigits("739")).toEqual([7, 3, 9]);
    expect(parseDigits("Seven, three, nine.")).toEqual([7, 3, 9]);
    expect(parseDigits("um, four oh two")).toEqual([4, 0, 2]);
    expect(parseDigits("eight, for, to")).toEqual([8, 4, 2]);
    expect(parseDigits("I don't know")).toEqual([]);
  });

  it("scores only an exact reverse", () => {
    expect(isReverse([7, 3, 9], [9, 3, 7])).toBe(true);
    expect(isReverse([7, 3, 9], [7, 3, 9])).toBe(false);
    expect(isReverse([7, 3, 9], [9, 3])).toBe(false);
    expect(isReverse([7, 3, 9], [9, 3, 7, 1])).toBe(false);
    expect(isReverse([5, 5], [5, 5])).toBe(true);
  });

  it("moves up after a correct answer, retries once after a miss, stops after two", () => {
    const s = new Staircase();
    expect(s.length).toBe(START_LEN);
    s.record(true);
    expect(s.length).toBe(4);
    s.record(false);
    expect(s.length).toBe(4);
    expect(s.done).toBe(false);
    s.record(true);
    expect(s.length).toBe(5);
    s.record(false);
    s.record(false);
    expect(s.done).toBe(true);
    expect(s.span).toBe(4);
    s.record(true);
    expect(s.trials).toHaveLength(5);
  });

  it("scores 0 when nothing was right, and stops at the longest length", () => {
    const none = new Staircase();
    none.record(false);
    none.record(false);
    expect(none.span).toBe(0);
    const all = new Staircase();
    for (let i = 0; i < 20; i++) all.record(true);
    expect(all.span).toBe(MAX_LEN);
    expect(all.done).toBe(true);
  });

  it("fits about four trials in a minute", () => {
    expect(trialSec(3) + trialSec(4) + trialSec(5) + trialSec(6)).toBeLessThan(75);
    expect(trialSec(3) + trialSec(4) + trialSec(5)).toBeLessThan(60);
  });

  it("averages the change only over sessions with both numbers", () => {
    expect(averageChange([])).toBeNull();
    expect(averageChange([{ before: 4, after: null }])).toBeNull();
    const a = averageChange([{ before: 4, after: 5 }, { before: 5, after: 5 }, { before: null, after: 6 }])!;
    expect(a.n).toBe(2);
    expect(a.before).toBe(4.5);
    expect(a.after).toBe(5);
    expect(a.change).toBe(0.5);
  });
});

describe("the number check runner", () => {
  /** A fake world: a clock that advances as things play, and a user who answers by a script. */
  async function runCheck(answer: (digits: number[], trial: number) => string, opts: { deadline?: number; which?: "before" | "after" } = {}) {
    const { ProofRunner, CHECK_BUDGET_SEC } = await import("@/lib/proof/runner");
    let t = 100;
    let heard: number[] = [];
    let trial = 0;
    const played: string[] = [];
    const states: string[] = [];
    const io = {
      now: () => t,
      play: async (id: string) => {
        played.push(id);
        t += id.includes("intro") || id.includes("again") ? 5 : 0.8;
      },
      playSequence: async (ids: string[], gap: number) => {
        heard = ids.map((id) => Number(id.replace("digit-", "")));
        t += ids.length * gap;
      },
      record: async (maxSec: number) => {
        t += Math.min(maxSec, 1 + heard.length * 0.7);
        return new Blob(["x"]);
      },
      transcribe: async () => {
        t += 1.2;
        return answer(heard, trial++);
      },
    };
    const r = new ProofRunner(io, { which: opts.which ?? "before", seed: 7, onState: (s) => states.push(s.phase) });
    const result = await r.run(opts.deadline ?? 100 + 60);
    return { result, played, states, elapsed: t - 100, CHECK_BUDGET_SEC };
  }
  const backwards = (d: number[]) => [...d].reverse().join(" ");

  it("someone who always gets it right climbs as far as the time allows, and stays inside the budget", async () => {
    const { result, elapsed, CHECK_BUDGET_SEC } = await runCheck(backwards);
    expect(result.span).toBeGreaterThanOrEqual(5);
    expect(result.trials.every((x) => x.correct)).toBe(true);
    expect(elapsed).toBeLessThanOrEqual(CHECK_BUDGET_SEC + 1.5);
  });

  it("two misses at a length end the check with the last length they got", async () => {
    const { result, played } = await runCheck((d) => (d.length >= 5 ? "one two" : backwards(d)));
    expect(result.span).toBe(4);
    expect(result.trials.map((x) => `${x.len}${x.correct ? "y" : "n"}`)).toEqual(["3y", "4y", "5n", "5n"]);
    expect(played[0]).toBe("line-proof-intro");
    expect(played[played.length - 1]).toBe("line-proof-done");
  });

  it("saying them forwards doesn't count", async () => {
    const { result } = await runCheck((d) => d.join(" "));
    expect(result.span).toBe(0);
  });

  it("the second check uses the short intro and the same rules", async () => {
    const { played, result } = await runCheck(backwards, { which: "after" });
    expect(played[0]).toBe("line-proof-again");
    expect(result.which).toBe("after");
  });

  it("with no time for a single trial the result is null, not zero", async () => {
    const { result } = await runCheck(backwards, { deadline: 100 + 8 });
    expect(result.span).toBeNull();
    expect(result.trials).toEqual([]);
  });

  it("is the same digits for the same seed", async () => {
    const seen: string[] = [];
    await runCheck((d) => (seen.push(d.join("")), backwards(d)));
    const again: string[] = [];
    await runCheck((d) => (again.push(d.join("")), backwards(d)));
    expect(seen).toEqual(again);
  });
});
