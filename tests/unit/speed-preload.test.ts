import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SpeedRound } from "@/lib/drills/speed-round";

/**
 * What the Speed round fetches, and when: the clips it plays first are asked for
 * first and alone, the rest a few at a time as it goes, and a round resumed
 * after a pause (questions only) fetches no sprint lines at all.
 */

let fetched: string[];
let pending: (() => void)[];

function round() {
  return new SpeedRound({
    ctx: { decodeAudioData: async () => ({}) as AudioBuffer, createBufferSource: () => ({ connect() {}, start() {}, stop() {}, onended: null }) } as unknown as AudioContext,
    outputs: [],
    mic: {} as MediaStream,
    now: () => performance.now() / 1000,
    userSpeaking: () => false,
    onState: () => undefined,
    onLog: () => undefined,
    onSprint: () => undefined,
    api: { transcribe: async () => "", segment: async () => [], check: async () => [] },
    seed: 1,
  });
}
const step = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const name = (url: string) => url.replace("/audio/prompts/", "").replace(".mp3", "");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  fetched = [];
  pending = [];
  // Each clip arrives only when the test lets it.
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => {
      fetched.push(name(url));
      return new Promise((res) => pending.push(() => res({ arrayBuffer: async () => new ArrayBuffer(8) })));
    }),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Speed round clip loading", () => {
  it("one sprint: the intro, 'Ready?', the category and 'Go' are fetched first, on their own", async () => {
    const r = round();
    void r.run(performance.now() / 1000 + 90, { sprints: 1 });
    await step(10);
    expect(fetched).toHaveLength(4);
    expect(fetched).toEqual(expect.arrayContaining(["line-sprint-intro", "line-ready", "line-go"]));
    expect(fetched).not.toContain("line-sprint-again");
    r.stop();
  });

  it("then only a small set ahead, never all the questions at once", async () => {
    const r = round();
    void r.run(performance.now() / 1000 + 90, { sprints: 1 });
    await step(10);
    for (const go of pending.splice(0)) go();
    await step(10);
    expect(fetched.length).toBeLessThanOrEqual(10);
    expect(fetched.filter((f) => f.startsWith("q-")).length).toBeLessThanOrEqual(4);
    expect(fetched).not.toContain("line-sprint-again");
    r.stop();
  });

  it("resumed after a pause (questions only): no sprint lines are fetched", async () => {
    const r = round();
    void r.run(performance.now() / 1000 + 60, { sprints: 0, switchOnly: true });
    await step(10);
    for (const go of pending.splice(0)) go();
    await step(10);
    expect(fetched.some((f) => /sprint|line-ready|line-go/.test(f))).toBe(false);
    expect(fetched[0]).toBe("line-switch-intro");
    r.stop();
  });
});
