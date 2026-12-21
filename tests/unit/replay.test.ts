import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { replay, scoreCases, type Trace, type TruthCase } from "@/lib/audio/replay";

/**
 * The timing test, replayed: the analyzer traces recorded by the fake-mic timing
 * harness (tests/timing/run-timing.mjs) run back through today's detectors.
 * Every one of the 20 recordings must land within 150 ms of its known timing.
 */

const dir = join(__dirname, "..", "timing", "traces");

for (const mode of ["direct", "webrtc"]) {
  const file = join(dir, `${mode}.trace.json`);
  describe.skipIf(!existsSync(file))(`recorded ${mode} trace`, () => {
    const data = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Trace & { cases: TruthCase[] }) : null;

    it("measures response start within 150 ms on all 20 recordings", () => {
      const { measurements } = replay(data!);
      const scored = scoreCases(data!.cases, measurements);
      if (process.env.REPLAY_TABLE) {
        console.table(scored.map((c) => ({ id: c.id, noise: c.noise, true: c.trueResponse.toFixed(3), measured: c.measured?.toFixed(3) ?? "—", err: c.errorMs, aiEnd: c.aiEndErrorMs, onset: c.onsetErrorMs })));
      }
      const misses = scored.filter((c) => c.errorMs === null || Math.abs(c.errorMs) > 150);
      expect(misses.map((c) => c.id)).toEqual([]);
      expect(scored).toHaveLength(20);
    });

    // The speech frames (32 ms) and the energy frames (10 ms) share a clock, and where one kind
    // falls on the other differs from run to run. The measurement must not depend on it. The
    // probabilities are interpolated: an approximation, close enough for a check of the energy side.
    it("holds wherever the speech frames fall on the energy frames", { timeout: 60_000 }, () => {
      const misses: string[] = [];
      for (let ms = -16; ms < 16; ms += 2) {
        const shift = ms / 1000;
        const vad = data!.vad.map(([t, p], i) => {
          const other = data!.vad[shift >= 0 ? Math.min(i + 1, data!.vad.length - 1) : Math.max(i - 1, 0)][1];
          const w = Math.abs(shift) / 0.032;
          return [Math.round((t + shift) * 1e6) / 1e6, p * (1 - w) + other * w];
        });
        const scored = scoreCases(data!.cases, replay({ ...data!, vad }).measurements);
        for (const c of scored) if (c.errorMs === null || Math.abs(c.errorMs) > 150) misses.push(`case ${c.id} at ${ms} ms: ${c.errorMs ?? "nothing measured"}`);
      }
      expect(misses).toEqual([]);
    });

    it("isn't moved by rounding where the two kinds of frame meet edge to edge", () => {
      const base = scoreCases(data!.cases, replay(data!).measurements).map((c) => c.measured);
      for (const hair of [-1e-7, 1e-7]) {
        const vad = data!.vad.map(([t, p]) => [t + hair, p]);
        expect(scoreCases(data!.cases, replay({ ...data!, vad }).measurements).map((c) => c.measured)).toEqual(base);
      }
    });

    it("gives the same numbers every time", () => {
      const a = scoreCases(data!.cases, replay(data!).measurements);
      const b = scoreCases(data!.cases, replay(data!).measurements);
      expect(b).toEqual(a);
    });
  });
}
