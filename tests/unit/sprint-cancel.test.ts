import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SpeedRound, type SpeedApi } from "@/lib/drills/speed-round";

/**
 * A sprint is counted only when its 30 seconds were recorded to the end. One stopped
 * part-way (Pause, Skip, End) is dropped before anything is uploaded; one that finished
 * is still counted if the round stops while the count is on its way.
 */

class FakeRecorder {
  static isTypeSupported = () => true;
  state: "inactive" | "recording" = "inactive";
  mimeType = "audio/webm";
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  start() {
    this.state = "recording";
  }
  stop() {
    if (this.state === "inactive") return;
    this.state = "inactive";
    // A partial recording still produces a blob, as MediaRecorder does.
    this.ondataavailable?.({ data: new Blob(["x"]) });
    queueMicrotask(() => this.onstop?.());
  }
}

let logs: { type: string; data: Record<string, unknown> }[];
let sprints: { count: number; durationSec: number }[];
let api: SpeedApi & { transcribe: ReturnType<typeof vi.fn>; check: ReturnType<typeof vi.fn> };

function round() {
  return new SpeedRound({
    ctx: {} as AudioContext,
    outputs: [],
    mic: {} as MediaStream,
    now: () => performance.now() / 1000,
    userSpeaking: () => false,
    onState: () => undefined,
    onLog: (type, data) => logs.push({ type, data }),
    onSprint: (r) => sprints.push({ count: r.count, durationSec: r.durationSec }),
    api,
    seed: 1,
  });
}
const step = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const drills = (kind: string) => logs.filter((l) => l.type === "drill" && l.data.kind === kind);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  vi.stubGlobal("MediaRecorder", FakeRecorder);
  // No prompt audio in a unit test: every line is skipped at once.
  vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new Error("offline"))));
  logs = [];
  sprints = [];
  api = {
    transcribe: vi.fn(async () => "apple, banana, cherry"),
    segment: async (_c, chunk) => [chunk],
    check: vi.fn(async (_c: string, items: string[]) => items.map((item) => ({ item, valid: true }))),
  };
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a sprint stopped part-way", () => {
  it("Pause, Skip or End 4 s in: nothing is uploaded or counted, and the log says it was cut short", async () => {
    const r = round();
    void r.run(performance.now() / 1000 + 90, { sprints: 1 });
    await step(4000);
    expect(drills("sprint_start")).toHaveLength(1);
    r.stop();
    await step(1000);
    expect(api.transcribe).not.toHaveBeenCalled();
    expect(sprints).toEqual([]);
    expect(logs.some((l) => l.type === "sprint_result")).toBe(false);
    const cut = drills("sprint_cancelled");
    expect(cut).toHaveLength(1);
    expect(cut[0].data.recordedSec).toBeCloseTo(4, 0);
  });

  it("a sprint recorded to the end is counted with its real length, even if the round stops while the count is out", async () => {
    let answer!: (t: string) => void;
    api.transcribe.mockImplementation(() => new Promise<string>((res) => (answer = res)));
    const r = round();
    void r.run(performance.now() / 1000 + 90, { sprints: 1 });
    await step(31_000);
    expect(api.transcribe).toHaveBeenCalledTimes(1);
    r.stop();
    answer("apple, banana, cherry");
    await step(100);
    expect(sprints).toEqual([{ count: 3, durationSec: 30 }]);
  });

  it("the first of two sprints is counted; the second, stopped part-way, is dropped", async () => {
    const r = round();
    void r.run(performance.now() / 1000 + 150, { sprints: 2 });
    await step(31_000);
    await step(5000);
    expect(drills("sprint_start")).toHaveLength(2);
    r.stop();
    await step(1000);
    expect(api.transcribe).toHaveBeenCalledTimes(1);
    expect(sprints).toEqual([{ count: 3, durationSec: 30 }]);
    expect(drills("sprint_cancelled")).toHaveLength(1);
  });

  it("a check that fails is logged as failed, never as a count of zero", async () => {
    api.check.mockRejectedValue(new Error("check failed"));
    const r = round();
    void r.run(performance.now() / 1000 + 90, { sprints: 1 });
    await step(31_000);
    await step(100);
    expect(sprints).toEqual([]);
    expect(logs.some((l) => l.type === "sprint_result")).toBe(false);
    expect(drills("sprint_failed")).toHaveLength(1);
    r.stop();
  });
});
