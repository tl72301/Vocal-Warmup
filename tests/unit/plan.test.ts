import { describe, expect, it } from "vitest";
import { BASE_SPLITS, planSession, scaleRounds, type LengthMin, type Mode } from "@/lib/conductor/plan";
import { estimateLiveSec } from "@/lib/conductor/plan";

const NOW = Date.UTC(2026, 10, 28, 14, 0, 0);
const min = (m: number) => m * 60_000;
const total = (rs: { durationSec: number }[]) => rs.reduce((a, r) => a + r.durationSec, 0);

describe("scaleRounds", () => {
  it("keeps the 10-minute splits exactly", () => {
    for (const mode of ["interview", "exam", "presentation"] as Mode[]) {
      const r = scaleRounds(mode, 600);
      expect(r.map((x) => x.durationSec)).toEqual(Object.values(BASE_SPLITS[mode]));
    }
    expect(scaleRounds("quick", 300).map((x) => x.durationSec)).toEqual([60, 90, 105, 45]);
  });

  it("scales 5 and 15 minutes in proportion, on 15-second steps, adding up exactly", () => {
    for (const mode of ["interview", "exam", "presentation", "quick"] as Mode[]) {
      for (const sec of [300, 315, 405, 555, 900]) {
        const r = scaleRounds(mode, sec);
        expect(total(r)).toBe(sec);
        for (const x of r) {
          expect(x.durationSec % 15).toBe(0);
          expect(x.durationSec).toBeGreaterThanOrEqual(15);
        }
      }
    }
    expect(scaleRounds("interview", 900).map((x) => x.durationSec)).toEqual([225, 180, 360, 135]);
    expect(scaleRounds("interview", 300).map((x) => x.durationSec)).toEqual([75, 60, 120, 45]);
  });
});

describe("planSession", () => {
  it("runs the full length when there is room before the event", () => {
    const p = planSession({ mode: "interview", lengthMin: 10, eventStartsAtMs: NOW + min(20), nowMs: NOW });
    expect(p.kind).toBe("full");
    expect(p.totalSec).toBe(600);
    expect(p.endsAtMs).toBe(NOW + min(10));
  });

  it("the general mode ('Something else') runs at 5, 10 or 15 minutes", () => {
    for (const len of [5, 10, 15] as const) expect(planSession({ mode: "quick", lengthMin: len, eventStartsAtMs: null, nowMs: NOW }).totalSec).toBe(len * 60);
    expect(planSession({ mode: "quick", lengthMin: 10, eventStartsAtMs: null, nowMs: NOW }).rounds.map((r) => r.durationSec)).toEqual([120, 180, 210, 90]);
  });

  it("always ends at least 3 minutes before the event, shrinking in proportion", () => {
    // 12 minutes to the event: 9 minutes available for a 10-minute session.
    const p = planSession({ mode: "exam", lengthMin: 10, eventStartsAtMs: NOW + min(12), nowMs: NOW });
    expect(p.kind).toBe("shrunk");
    expect(p.totalSec).toBe(540);
    expect(p.endsAtMs).toBeLessThanOrEqual(NOW + min(12) - min(3));
    expect(total(p.rounds)).toBe(540);
  });

  it("never plans past the deadline, for any start time", () => {
    for (let lead = 0; lead <= 25 * 60; lead += 7) {
      for (const lengthMin of [5, 10, 15] as LengthMin[]) {
        const event = NOW + lead * 1000;
        const p = planSession({ mode: "presentation", lengthMin, eventStartsAtMs: event, nowMs: NOW });
        if (p.kind !== "too-late") expect(p.endsAtMs).toBeLessThanOrEqual(event - min(3));
        expect(total(p.rounds)).toBe(p.totalSec);
      }
    }
  });

  it("runs Lock in only with less than 5 minutes, and nothing with under 30 seconds", () => {
    const p = planSession({ mode: "interview", lengthMin: 10, eventStartsAtMs: NOW + min(6), nowMs: NOW });
    expect(p.kind).toBe("lockin-only");
    expect(p.rounds.map((r) => r.id)).toEqual(["lockin"]);
    expect(p.totalSec).toBe(120);
    const late = planSession({ mode: "interview", lengthMin: 10, eventStartsAtMs: NOW + min(3) + 20_000, nowMs: NOW });
    expect(late.kind).toBe("too-late");
  });

  it("plans an extra speed round only when it fits before the event", () => {
    const p = planSession({ mode: "interview", lengthMin: 10, eventStartsAtMs: NOW + min(6), nowMs: NOW, only: { round: "speed", sec: 120 } });
    expect(p.kind).toBe("extra");
    expect(p.rounds.map((r) => [r.id, r.durationSec])).toEqual([["speed", 120]]);
    const late = planSession({ mode: "interview", lengthMin: 10, eventStartsAtMs: NOW + min(3.9), nowMs: NOW, only: { round: "speed", sec: 120 } });
    expect(late.kind).toBe("too-late");
  });
});

describe("proof mode and rest sessions", () => {
  const NOW = Date.UTC(2026, 11, 3, 14, 0, 0);
  const ids = (p: ReturnType<typeof planSession>) => p.rounds.map((r) => r.id);

  it("puts a one-minute check on each side, two minutes longer in all", () => {
    const p = planSession({ mode: "exam", lengthMin: 10, eventStartsAtMs: null, nowMs: NOW, proof: true });
    expect(ids(p)).toEqual(["check1", "loosen", "speed", "game", "lockin", "check2"]);
    expect(p.totalSec).toBe(720);
    expect(p.rounds[0].durationSec).toBe(60);
    expect(p.rounds[5].durationSec).toBe(60);
    expect(p.proof).toBe(true);
    expect(p.rounds.reduce((a, r) => a + r.durationSec, 0)).toBe(p.totalSec);
  });

  it("still ends 3 minutes before the event, shrinking the warm-up to make room", () => {
    const event = NOW + 14 * 60_000; // 11 minutes available
    const p = planSession({ mode: "presentation", lengthMin: 10, eventStartsAtMs: event, nowMs: NOW, proof: true });
    expect(p.kind).toBe("shrunk");
    expect(p.totalSec).toBe(660);
    expect(event - p.endsAtMs).toBe(180_000);
    expect(ids(p)[0]).toBe("check1");
    expect(ids(p)[5]).toBe("check2");
  });

  it("drops the checks when there is no room for them", () => {
    const event = NOW + 9 * 60_000; // 6 minutes available: a 5-minute warm-up fits, the checks don't
    const p = planSession({ mode: "quick", lengthMin: 5, eventStartsAtMs: event, nowMs: NOW, proof: true });
    expect(p.proof).toBeFalsy();
    expect(ids(p)).toEqual(["loosen", "speed", "game", "lockin"]);
  });

  it("never adds checks to an extra speed round", () => {
    const p = planSession({ mode: "quick", lengthMin: 5, eventStartsAtMs: null, nowMs: NOW, proof: true, only: { round: "speed", sec: 120 } });
    expect(ids(p)).toEqual(["speed"]);
  });

  it("a rest session is two checks around quiet time of the same length", () => {
    const p = planSession({ mode: "interview", lengthMin: 10, eventStartsAtMs: null, nowMs: NOW, rest: true });
    expect(p.kind).toBe("rest");
    expect(ids(p)).toEqual(["check1", "rest", "check2"]);
    expect(p.rounds[1].durationSec).toBe(600);
    expect(p.totalSec).toBe(720);
    expect(estimateLiveSec(p)).toBe(0);
  });

  it("a rest session also ends before the event, or doesn't start", () => {
    const p = planSession({ mode: "interview", lengthMin: 10, eventStartsAtMs: NOW + 10 * 60_000, nowMs: NOW, rest: true });
    expect(p.totalSec).toBe(420);
    expect(p.rounds[1].durationSec).toBe(300);
    const late = planSession({ mode: "interview", lengthMin: 10, eventStartsAtMs: NOW + 6 * 60_000, nowMs: NOW, rest: true });
    expect(late.kind).toBe("too-late");
  });

  it("live minutes with proof mode are the same warm-up, without the checks", () => {
    const plain = estimateLiveSec(planSession({ mode: "interview", lengthMin: 10, eventStartsAtMs: null, nowMs: NOW }));
    const proof = estimateLiveSec(planSession({ mode: "interview", lengthMin: 10, eventStartsAtMs: null, nowMs: NOW, proof: true }));
    expect(Math.abs(plain - proof)).toBeLessThanOrEqual(15);
  });
});
