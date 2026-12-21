import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The chime has an audio context of its own. A device that stops the audio (a call,
 * the lock screen) stops it too, and nothing else starts it again: a ring wakes it,
 * and a ring that can't sound now is dropped instead of sounding late.
 */

class FakeContext {
  static made: FakeContext[] = [];
  state = "running";
  currentTime = 0;
  destination = {};
  oscillators = 0;
  resumes = 0;
  /** What a resume does: start now, start after `ms`, or refuse. */
  wake: { after: number } | "refuse" = { after: 0 };
  constructor() {
    FakeContext.made.push(this);
  }
  async resume() {
    this.resumes++;
    if (this.wake === "refuse") throw new Error("held by the device");
    if (this.wake.after) await new Promise((r) => setTimeout(r, (this.wake as { after: number }).after));
    this.state = "running";
  }
  createGain() {
    const param = { value: 0, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} };
    const node = { gain: param, connect: (to: unknown) => to };
    return node;
  }
  createOscillator() {
    this.oscillators++;
    return { type: "sine", frequency: { value: 0 }, connect: (to: unknown) => to, start() {}, stop() {} };
  }
}

async function load() {
  vi.resetModules();
  FakeContext.made = [];
  vi.stubGlobal("AudioContext", FakeContext);
  const m = await import("@/lib/sound/chime");
  m.unlockChimes();
  return { ...m, ctx: FakeContext.made[0] };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the chime after the device stopped the audio", () => {
  it("rings at once on a running context", async () => {
    const { chime, ctx } = await load();
    chime("round");
    expect(ctx.oscillators).toBeGreaterThan(0);
    expect(ctx.resumes).toBe(0);
  });

  it("wakes a stopped context for the ring, whatever the device calls the state", async () => {
    for (const state of ["suspended", "interrupted"]) {
      const { chime, ctx } = await load();
      ctx.state = state;
      chime("round");
      // Nothing is put on a stopped context: it would all sound together when it next starts.
      expect(ctx.oscillators).toBe(0);
      await vi.advanceTimersByTimeAsync(10);
      expect(ctx.state).toBe("running");
      expect(ctx.oscillators).toBeGreaterThan(0);
    }
  });

  it("drops a ring the device won't let sound", async () => {
    const { chime, ctx } = await load();
    ctx.state = "interrupted";
    ctx.wake = "refuse";
    chime("round");
    chime("round");
    await vi.advanceTimersByTimeAsync(5000);
    expect(ctx.oscillators).toBe(0);
    // The call is over: the next ring sounds once, with nothing saved up behind it.
    ctx.wake = { after: 0 };
    chime("end");
    await vi.advanceTimersByTimeAsync(10);
    const one = ctx.oscillators;
    expect(one).toBeGreaterThan(0);
    expect(one).toBeLessThanOrEqual(6);
  });

  it("drops a ring whose context took too long to wake: a late chime marks nothing", async () => {
    const { chime, ctx } = await load();
    ctx.state = "suspended";
    ctx.wake = { after: 4000 };
    chime("round");
    await vi.advanceTimersByTimeAsync(5000);
    expect(ctx.state).toBe("running");
    expect(ctx.oscillators).toBe(0);
  });

  it("a tap that unlocks the chimes wakes an interrupted context too", async () => {
    const { unlockChimes, ctx } = await load();
    ctx.state = "interrupted";
    unlockChimes();
    await vi.advanceTimersByTimeAsync(10);
    expect(ctx.state).toBe("running");
  });
});
