import { describe, expect, it } from "vitest";
import { Conductor, type Effect, type TickInput } from "@/lib/conductor/conductor";

/**
 * The conductor's own decisions, from the actual plan: which round needs a voice
 * first, how Pause, Skip, Resume and Wrap up end a pause, and what a device that
 * slept through rounds delivers when it wakes.
 */

const WALL = Date.UTC(2026, 11, 12, 10, 0, 0);
const quiet = { speaking: false, lastStart: null, lastEnd: null };
const at = (mono: number, extra: Partial<TickInput> = {}): TickInput => ({ mono, wallMs: WALL + mono * 1000, userSpeaking: false, ai: quiet, ...extra });
const types = (fx: Effect[]) => fx.map((e) => e.type);

function run(c: Conductor, from: number, to: number) {
  const out: { t: number; e: Effect }[] = [];
  for (let t = from; t <= to && c.phase !== "done"; t = Math.round((t + 0.1) * 10) / 10) for (const e of c.tick(at(t))) out.push({ t, e });
  return out;
}
const mins = (m: number) => WALL + m * 60_000;

describe("the first round's voice comes from the plan that actually runs", () => {
  it("proof on, a 5-minute warm-up 9 minutes before the event: the checks don't fit, so the voice joins at the mic check", () => {
    const c = new Conductor({ mode: "quick", lengthMin: 5, eventStartsAtMs: mins(9), proof: true });
    c.beginPreflight(WALL);
    expect(c.voiceAtStart).toBe(true);
    expect(c.heardUser()).toEqual([{ type: "connect_voice" }]);
  });

  it("the mic check runs past the cutoff (checks fit then, not at the countdown): the voice connects before round one's instructions", () => {
    // 10.5 minutes away: proof's two checks fit. A minute of mic check later they don't.
    const c = new Conductor({ mode: "quick", lengthMin: 5, eventStartsAtMs: mins(10.5), proof: true });
    c.beginPreflight(WALL);
    expect(c.voiceAtStart).toBe(false);
    expect(c.heardUser()).toEqual([]);
    c.startCountdown(60, WALL + 60_000);
    const fx = run(c, 60, 63.1);
    const first = fx.findIndex((x) => x.e.type === "start_round");
    const connect = fx.findIndex((x) => x.e.type === "connect_voice");
    expect(first).toBeGreaterThanOrEqual(0);
    expect((fx[first].e as Extract<Effect, { type: "start_round" }>).round.id).toBe("loosen");
    expect(connect).toBeGreaterThanOrEqual(0);
    expect(connect).toBeLessThan(first);
  });

  it("only Lock in fits: it gets a voice before it starts", () => {
    const c = new Conductor({ mode: "quick", lengthMin: 5, eventStartsAtMs: mins(4.75), proof: true });
    c.beginPreflight(WALL);
    const fx = [...c.startCountdown(0, WALL).map((e) => ({ t: 0, e })), ...run(c, 0, 3.1)];
    const first = fx.findIndex((x) => x.e.type === "start_round");
    expect((fx[first].e as Extract<Effect, { type: "start_round" }>).round.id).toBe("lockin");
    expect(fx.slice(0, first).some((x) => x.e.type === "connect_voice")).toBe(true);
  });

  it("a real proof session keeps its first check voice-free; a rest session never starts a voice", () => {
    const proof = new Conductor({ mode: "quick", lengthMin: 5, eventStartsAtMs: null, proof: true });
    proof.beginPreflight(WALL);
    expect(proof.heardUser()).toEqual([]);
    expect(proof.startCountdown(0, WALL)).toEqual([]);
    const pf = run(proof, 0, 70);
    expect(pf.filter((x) => x.e.type === "connect_voice").map((x) => x.t)).toEqual([53]);
    const rest = new Conductor({ mode: "quick", lengthMin: 5, eventStartsAtMs: null, rest: true });
    rest.beginPreflight(WALL);
    rest.heardUser();
    rest.startCountdown(0, WALL);
    expect(run(rest, 0, 800).filter((x) => x.e.type === "connect_voice")).toEqual([]);
  });

  it("no voice is reopened at the countdown when the event is already too close", () => {
    const c = new Conductor({ mode: "quick", lengthMin: 5, eventStartsAtMs: mins(3.2), proof: false });
    c.beginPreflight(WALL);
    expect(c.startCountdown(0, WALL)).toEqual([]);
  });
});

describe("pause ends once, whatever ends it", () => {
  const live = () => {
    const c = new Conductor({ mode: "quick", lengthMin: 5, eventStartsAtMs: null });
    c.beginPreflight(WALL);
    c.heardUser();
    c.startCountdown(0, WALL);
    run(c, 0, 10);
    return c;
  };
  it("Pause in Loosen up, then Skip: the pause ends before the next round starts", () => {
    const c = live();
    expect(types(c.pause(10))).toContain("paused");
    const fx = c.skip(15);
    const end = fx.findIndex((e) => e.type === "paused" && !e.on);
    const start = fx.findIndex((e) => e.type === "start_round");
    expect(end).toBeGreaterThanOrEqual(0);
    expect(end).toBeLessThan(start);
    expect(c.view(15, WALL + 15_000).paused).toBe(false);
  });
  it("Wrap up while paused: the pause ends, then Lock in starts", () => {
    const c = live();
    c.pause(10);
    const fx = c.wrapUp(20);
    expect(types(fx).indexOf("paused")).toBeGreaterThanOrEqual(0);
    expect(types(fx).indexOf("paused")).toBeLessThan(types(fx).indexOf("start_round"));
  });
  it("Resume: the pause ends exactly once", () => {
    const c = live();
    c.pause(10);
    expect(c.resume(14).filter((e) => e.type === "paused")).toEqual([{ type: "paused", on: false }]);
    expect(c.resume(15)).toEqual([]);
  });
  it("a pause long enough to let the voice go: Resume brings it back before the round's instructions", () => {
    const c = live();
    c.pause(10);
    const during = run(c, 10, 40);
    expect(during.some((x) => x.e.type === "release_voice")).toBe(true);
    const fx = c.resume(40);
    expect(types(fx).indexOf("connect_voice")).toBeLessThan(types(fx).indexOf("start_round"));
  });
  it("the session reaches its closing line while paused: the pause ends there too", () => {
    const c = live();
    c.pause(200);
    const fx = run(c, 200, 300).map((x) => x.e);
    expect(fx.some((e) => e.type === "paused" && !e.on)).toBe(true);
  });
});

describe("a resume that lands in a different round starts it as a new round", () => {
  it("Pause Quick at 59 s, resume at 65 s: Loosen up is dropped, and Speed starts fresh (not 'resumed')", () => {
    const c = new Conductor({ mode: "quick", lengthMin: 5, eventStartsAtMs: null });
    c.beginPreflight(WALL);
    c.heardUser();
    c.startCountdown(-3, WALL - 3000);
    run(c, -3, 59);
    expect(c.schedule[c.index].id).toBe("loosen");
    c.pause(59);
    const fx = c.resume(65);
    const start = fx.find((e) => e.type === "start_round") as Extract<Effect, { type: "start_round" }>;
    expect(start.round.id).toBe("speed");
    expect(start.resumed).toBeFalsy();
    expect(types(fx)).toContain("chime");
  });
  it("resumed in the same round: still 'resumed' (Game speed's opening carries on)", () => {
    const c = new Conductor({ mode: "quick", lengthMin: 5, eventStartsAtMs: null });
    c.beginPreflight(WALL);
    c.heardUser();
    c.startCountdown(-3, WALL - 3000);
    run(c, -3, 30);
    c.pause(30);
    const start = c.resume(34).find((e) => e.type === "start_round") as Extract<Effect, { type: "start_round" }>;
    expect(start.round.id).toBe("loosen");
    expect(start.resumed).toBe(true);
  });
});

describe("a device that slept through rounds", () => {
  it("wakes 200 s later: only the round it wakes into starts, with one chime", () => {
    const c = new Conductor({ mode: "quick", lengthMin: 5, eventStartsAtMs: null });
    c.beginPreflight(WALL);
    c.heardUser();
    c.startCountdown(-3, WALL - 3000);
    run(c, -3, 65);
    const fx = c.tick(at(265));
    expect(fx.filter((e) => e.type === "start_round")).toHaveLength(1);
    expect(fx.filter((e) => e.type === "chime")).toHaveLength(1);
    const start = fx.find((e) => e.type === "start_round") as Extract<Effect, { type: "start_round" }>;
    expect(start.round.id).toBe(c.schedule[c.index].id);
  });
});
