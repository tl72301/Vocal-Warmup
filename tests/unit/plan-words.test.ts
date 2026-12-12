import { describe, expect, it } from "vitest";
import { lessThan, planHeading, planSession, promisesScore, sameRounds } from "@/lib/conductor/plan";

/** What Home and the mic check say about a plan matches the plan that runs. */

const NOW = Date.UTC(2026, 11, 12, 10, 0, 0);
const min = (m: number) => NOW + m * 60_000;

describe("plan heading", () => {
  it("a full plan says its length", () => {
    expect(planHeading(planSession({ mode: "quick", lengthMin: 5, eventStartsAtMs: null, nowMs: NOW }))).toBe("Your 5-minute warm-up");
  });
  it("Lock in only says so, with its real length, and promises no score", () => {
    const p = planSession({ mode: "quick", lengthMin: 5, eventStartsAtMs: min(4.75), nowMs: NOW });
    expect(p.kind).toBe("lockin-only");
    expect(planHeading(p)).toBe("Lock in only · 1:45");
    expect(promisesScore(p)).toBe(false);
  });
  it("proof mode's checks make a 5-minute warm-up seven minutes, and the heading says that", () => {
    const p = planSession({ mode: "quick", lengthMin: 5, eventStartsAtMs: null, nowMs: NOW, proof: true });
    expect(p.totalSec).toBe(420);
    expect(planHeading(p)).toBe("Your 7-minute warm-up, with two number checks");
  });
  it("a shortened plan says its length", () => {
    const p = planSession({ mode: "interview", lengthMin: 10, eventStartsAtMs: min(11), nowMs: NOW });
    expect(p.kind).toBe("shrunk");
    expect(planHeading(p)).toBe("Your 8-minute warm-up");
  });
  it("too late and rest sessions", () => {
    expect(planHeading(planSession({ mode: "quick", lengthMin: 5, eventStartsAtMs: min(3.2), nowMs: NOW }))).toBe("No time for a warm-up");
    expect(planHeading(planSession({ mode: "quick", lengthMin: 5, eventStartsAtMs: null, nowMs: NOW, rest: true }))).toBe("Rest session · 7:00");
  });
  it("a full warm-up promises a score", () => {
    expect(promisesScore(planSession({ mode: "quick", lengthMin: 5, eventStartsAtMs: null, nowMs: NOW }))).toBe(true);
  });
});

describe("rest session eligibility comes from the rest plan", () => {
  it("6 minutes before the event Lock in still fits but a rest session doesn't", () => {
    const warm = planSession({ mode: "quick", lengthMin: 5, eventStartsAtMs: min(6), nowMs: NOW, proof: true });
    const rest = planSession({ mode: "quick", lengthMin: 5, eventStartsAtMs: min(6), nowMs: NOW, rest: true });
    expect(warm.kind).not.toBe("too-late");
    expect(rest.kind).toBe("too-late");
  });
});

describe("the same plan, a little later", () => {
  // Start and the mic check stop to say so only when a different plan would run.
  const at = (sec: number, eventMin: number, mode: "interview" | "exam" = "interview") =>
    planSession({ mode, lengthMin: 10, eventStartsAtMs: min(eventMin), nowMs: NOW + sec * 1000 });

  it("a short plan 15 s shorter runs the same rounds: Start doesn't stop for it", () => {
    expect(planHeading(at(0, 9))).toBe("Your 6-minute warm-up");
    expect(planHeading(at(5, 9))).toBe("Your 5:45 warm-up");
    expect(sameRounds(at(0, 9), at(5, 9))).toBe(true);
    expect(sameRounds(at(15, 5.3, "exam"), at(30, 5.3, "exam"))).toBe(true);
  });

  it("Lock in only, or too late, is a different plan", () => {
    expect(at(0, 8.5).kind).toBe("shrunk");
    expect(at(60, 8.5).kind).toBe("lockin-only");
    expect(sameRounds(at(0, 8.5), at(60, 8.5))).toBe(false);
    expect(sameRounds(at(0, 5.3, "exam"), at(150, 5.3, "exam"))).toBe(false);
  });

  it("only a plan that got smaller is time moving on: one that got longer is not", () => {
    // Lock in only instead of a warm-up, nothing instead of Lock in only, 9:45 instead of ten minutes.
    expect(lessThan(at(60, 8.5), at(0, 8.5))).toBe(true);
    expect(lessThan(at(150, 5.3, "exam"), at(0, 5.3, "exam"))).toBe(true);
    expect(at(0, 13).kind).toBe("full");
    expect(at(20, 13).kind).toBe("shrunk");
    expect(lessThan(at(20, 13), at(0, 13))).toBe(true);
    // The other way round (the mic check took less time than was allowed for): never.
    expect(lessThan(at(0, 13), at(20, 13))).toBe(false);
    expect(lessThan(at(0, 8.5), at(60, 8.5))).toBe(false);
    // The same rounds 15 s shorter is not a different plan at all.
    expect(lessThan(at(5, 9), at(0, 9))).toBe(false);
  });
});
