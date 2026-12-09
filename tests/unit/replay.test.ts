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

    it("gives the same numbers every time", () => {
      const a = scoreCases(data!.cases, replay(data!).measurements);
      const b = scoreCases(data!.cases, replay(data!).measurements);
      expect(b).toEqual(a);
    });
  });
}
