import { describe, expect, it } from "vitest";
import type { LogEvent } from "@/lib/events/log";
import { timelineOf } from "@/lib/store/export";

describe("the numbers export's timeline", () => {
  it("keeps times, labels and word counts, never words", () => {
    const log: LogEvent[] = [
      { t: 0, type: "note", data: { round: "game", index: 2 } },
      { t: 1000, type: "game", data: { step: "ask", kind: "question", level: 3, text: "SECRET question from your material" } },
      { t: 1500, type: "ai_audio_start", at: 1.5 },
      { t: 4200, type: "user_transcript", data: { text: " SECRET words I said" } },
      { t: 5000, type: "note", data: { closing: true, voice: true } },
    ];
    const out = JSON.stringify(timelineOf(log));
    expect(out).not.toMatch(/SECRET/);
    expect(out).not.toMatch(/"text"/);
    expect(timelineOf(log)[1]).toEqual({ t: 1, type: "game", data: { step: "ask", kind: "question", level: 3 } });
    expect(timelineOf(log)[3]).toEqual({ t: 4.2, type: "user_transcript", data: { words: 4 } });
    expect(timelineOf(log)[2]).toEqual({ t: 1.5, type: "ai_audio_start", at: 1.5 });
  });

  it("keeps what the checker needs: an early hand-over and an opening carried on after a pause", () => {
    const log: LogEvent[] = [
      { t: 1000, type: "game", data: { step: "ask", kind: "opener", level: 2, carryOn: true, text: "SECRET opener" } },
      { t: 2000, type: "note", data: { advance: "game", next: "lockin" } },
    ];
    expect(timelineOf(log)).toEqual([
      { t: 1, type: "game", data: { step: "ask", kind: "opener", level: 2, carryOn: true } },
      { t: 2, type: "note", data: { advance: "game", next: "lockin" } },
    ]);
  });

  it("keeps which voice model answered and how readily it replied in a pause", () => {
    const log: LogEvent[] = [{ t: 500, type: "voice_connected", data: { model: "gpt-live", live: "gpt-live-1.2", eagerness: "low", createMs: 812, connectMs: 1400, gen: 2 } }];
    expect(timelineOf(log)[0]).toEqual({ t: 0.5, type: "voice_connected", data: { model: "gpt-live", live: "gpt-live-1.2", eagerness: "low", createMs: 812, connectMs: 1400, gen: 2 } });
  });
});
