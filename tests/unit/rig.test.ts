import { describe, expect, it } from "vitest";
import { AUDIO_LOST_LIMIT_MS, MIC_DRIFT_LIMIT_MS, clockStats, endMarker, replayDifferences, rigReport, type RigEvidence } from "@/lib/lab/rig";
import { replay } from "@/lib/audio/replay";

/** Loud samples every 10 ms (one analyser frame) from `at` for `ms`. */
const loud = (at: number, ms: number) => Array.from({ length: Math.round(ms / 10) }, (_, i) => at + i * 0.01);
/** [real, audio] samples every 250 ms for `sec`, the audio clock running at `rate`. */
const steady = (sec: number, rate = 1) => Array.from({ length: Math.round(sec * 4) + 1 }, (_, i) => [i * 0.25, i * 0.25 * rate] as [number, number]);

const sound: RigEvidence = { mode: "direct", syncFound: true, endExpected: 230.0, end: { at: 230.004, lengthMs: 50 }, clock: clockStats(steady(200)) };

describe("the timing rig: finding the closing sync burst", () => {
  it("is the last loud thing in the recording: short, after quiet", () => {
    const hits = [...loud(40, 900), ...loud(120, 1400), ...loud(190, 700), ...loud(199.48, 60)];
    expect(endMarker(hits)).toEqual({ at: 199.48, lengthMs: expect.closeTo(50, 5) });
  });

  it("nothing loud at all: no marker", () => {
    expect(endMarker([])).toBeNull();
  });

  it("a recording that stopped before its end ends on speech, which is too long to be the burst", () => {
    expect(endMarker([...loud(40, 900), ...loud(190, 700)])).toBeNull();
  });

  it("a short loud sound in the middle of talking isn't the burst: it needs quiet before it", () => {
    expect(endMarker([...loud(190, 700), ...loud(190.9, 60)])).toBeNull();
  });

  it("the burst alone (a silent recording but for its markers) is found", () => {
    expect(endMarker(loud(199.48, 60))?.at).toBe(199.48);
  });
});

describe("the timing rig: the audio clock against the real one", () => {
  it("in step: nothing lost", () => {
    const c = clockStats(steady(200))!;
    expect(c.audioPerWall).toBeCloseTo(1, 6);
    expect(c.lostMs).toBeCloseTo(0, 3);
    expect(c.worstStallMs).toBeCloseTo(0, 3);
  });

  it("an audio clock that counts 98.9% of real time is 2.2 s behind after 200 s", () => {
    const c = clockStats(steady(200, 0.989))!;
    expect(c.audioPerWall).toBeCloseTo(0.989, 4);
    expect(c.lostMs).toBeCloseTo(2200, 0);
  });

  it("one stall shows as the longest stretch behind", () => {
    const samples = steady(10);
    // From 5 s on the audio clock is 0.4 s behind: it stood still while real time went on.
    for (const s of samples) if (s[0] >= 5) s[1] -= 0.4;
    const c = clockStats(samples)!;
    expect(c.worstStallMs).toBeCloseTo(400, 3);
    expect(c.lostMs).toBeCloseTo(400, 3);
  });

  it("too little to go on: no figures", () => {
    expect(clockStats([])).toBeNull();
    expect(clockStats([[1, 1]])).toBeNull();
  });
});

describe("the timing rig: sound, or a setup failure in plain words", () => {
  it("a rig that held has nothing to report", () => {
    const r = rigReport(sound);
    expect(r).toMatchObject({ ok: true, problems: [] });
    expect(r.micDriftMs).toBeCloseTo(4, 3);
  });

  it("the limits are tight: a couple of analyser frames of drift, a tenth of a second of lost audio", () => {
    expect(MIC_DRIFT_LIMIT_MS).toBeLessThanOrEqual(30);
    expect(AUDIO_LOST_LIMIT_MS).toBeLessThanOrEqual(150);
    expect(rigReport({ ...sound, end: { at: 230.024, lengthMs: 50 } }).ok).toBe(true);
    expect(rigReport({ ...sound, end: { at: 230.03, lengthMs: 50 } }).ok).toBe(false);
    expect(rigReport({ ...sound, end: { at: 229.97, lengthMs: 50 } }).ok).toBe(false);
  });

  it("a starved machine: the recording ran ahead of the audio clock, and the audio clock lost real time", () => {
    // What a browser frozen 30 ms in every 100 looks like: answers arrive earlier and earlier on the audio clock.
    const r = rigReport({ ...sound, end: { at: 227.8, lengthMs: 50 }, clock: clockStats(steady(200, 0.989)) });
    expect(r.ok).toBe(false);
    expect(r.micDriftMs).toBeCloseTo(-2200, 0);
    expect(r.problems).toHaveLength(2);
    expect(r.problems[0]).toMatch(/drifted 2200 ms apart/);
    expect(r.problems[0]).toMatch(/ran ahead of the audio clock/);
    expect(r.problems[1]).toMatch(/98\.9% of real time/);
    expect(r.problems[1]).toMatch(/CPU quota/);
  });

  it("the recording fell behind the audio clock: said the other way round", () => {
    const r = rigReport({ ...sound, end: { at: 230.3, lengthMs: 50 } });
    expect(r.problems[0]).toMatch(/drifted 300 ms apart/);
    expect(r.problems[0]).toMatch(/ran behind the audio clock/);
  });

  it("no closing burst: the microphone lost sound", () => {
    const r = rigReport({ ...sound, end: null });
    expect(r.ok).toBe(false);
    expect(r.micDriftMs).toBeNull();
    expect(r.problems[0]).toMatch(/closing sync burst never arrived/);
  });

  it("no opening burst: the microphone isn't the recording, and nothing else is claimed", () => {
    const r = rigReport({ mode: "direct", syncFound: false, endExpected: null, end: null, clock: null });
    expect(r.ok).toBe(false);
    expect(r.problems).toEqual([expect.stringMatching(/opening sync burst never arrived/)]);
  });

  it("an older recording with no closing burst is judged on what there is", () => {
    expect(rigReport({ ...sound, endExpected: null, end: null })).toMatchObject({ ok: true, micDriftMs: null });
  });

  describe("through the WebRTC loopback", () => {
    const loop: RigEvidence = { ...sound, mode: "webrtc", loopbackState: "connected", calibrationSent: 3, calibrationHeard: 3 };

    it("a loopback that carried every click and marker is sound", () => {
      expect(rigReport(loop).ok).toBe(true);
      expect(rigReport({ ...loop, calibrationHeard: 2 }).ok).toBe(true);
    });

    it("a silent loopback is a setup failure, not twenty missed cases", () => {
      const r = rigReport({ ...loop, syncFound: false, endExpected: null, end: null, calibrationHeard: 0 });
      expect(r.ok).toBe(false);
      expect(r.problems).toEqual([expect.stringMatching(/loopback is silent: none of 3 calibration clicks arrived/)]);
    });

    it("a loopback that never connected says so, with its state", () => {
      const r = rigReport({ ...loop, syncFound: false, endExpected: null, end: null, loopbackState: "failed", calibrationHeard: 0 });
      expect(r.problems).toEqual([expect.stringMatching(/did not connect \(state: failed\)/)]);
    });

    it("one click in three is too few to measure the delay", () => {
      const r = rigReport({ ...loop, syncFound: false, endExpected: null, end: null, calibrationHeard: 1 });
      expect(r.problems).toEqual([expect.stringMatching(/only 1 of 3 calibration clicks/)]);
    });

    it("a marker that went missing mid-run leaves its case without ground truth", () => {
      const r = rigReport({ ...loop, markersMissing: [7] });
      expect(r.ok).toBe(false);
      expect(r.problems).toEqual([expect.stringMatching(/No marker arrived on the partner's channel for case 7: there is no ground truth for it/)]);
      expect(rigReport({ ...loop, markersMissing: [3, 9, 12] }).problems[0]).toMatch(/cases 3, 9, 12: there is no ground truth for them/);
    });
  });
});

describe("a replay of the run's own recording", () => {
  // The partner speaks from 1 s to 2 s; the answer starts at 2.8 s and lasts a second.
  const amp = (dbv: number) => Math.pow(10, dbv / 20);
  const frames = Array.from({ length: 600 }, (_, i) => {
    const t = i / 100;
    return [t, amp(t >= 2.8 && t < 3.8 ? -24 : -85), amp(t >= 1 && t < 2 ? -20 : -85), 0];
  });
  const vad = Array.from({ length: Math.floor(6 / 0.032) }, (_, i) => [i * 0.032, i * 0.032 >= 2.8 && i * 0.032 < 3.8 ? 0.95 : 0.02]);
  const trace = { frames, vad };
  const measured = replay(trace).measurements.find((m) => m.kind === "response");
  const seconds = measured && measured.kind === "response" ? measured.seconds : NaN;

  it("measures the answer in this made-up recording", () => {
    expect(seconds).toBeGreaterThan(0.7);
    expect(seconds).toBeLessThan(0.9);
  });

  it("agrees when the browser measured the same", () => {
    expect(replayDifferences([{ id: 1, trueOnset: 2.8, detectedResponse: seconds }], trace)).toEqual([]);
    expect(replayDifferences([{ id: 1, trueOnset: 2.8, detectedResponse: seconds + 0.002 }], trace)).toEqual([]);
  });

  it("names a case the browser measured differently, or didn't measure", () => {
    expect(replayDifferences([{ id: 7, trueOnset: 2.8, detectedResponse: seconds + 0.19 }], trace)).toEqual([{ id: 7, liveMs: Math.round((seconds + 0.19) * 1000), replayMs: Math.round(seconds * 1000) }]);
    expect(replayDifferences([{ id: 7, trueOnset: 2.8, detectedResponse: null }], trace)).toEqual([{ id: 7, liveMs: null, replayMs: Math.round(seconds * 1000) }]);
  });

  it("agrees on an answer neither of them measured", () => {
    expect(replayDifferences([{ id: 2, trueOnset: 5.2, detectedResponse: null }], trace)).toEqual([]);
    expect(replayDifferences([{ id: 2, trueOnset: 5.2, detectedResponse: 1.1 }], trace)).toEqual([{ id: 2, liveMs: 1100, replayMs: null }]);
  });
});
