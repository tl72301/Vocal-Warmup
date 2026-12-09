import { describe, expect, it } from "vitest";
import { ClockMap } from "@/lib/audio/clock";
import type { LogEvent } from "@/lib/events/log";
import { answersFromLog, openerFromLog } from "@/lib/scoring/from-log";
import { flowScore } from "@/lib/scoring/score";

/**
 * Real sessions on one laptop: while the live voice was connected the audio
 * clock ran at 0.755 of real time. A 4 s answer read as 3 s.
 */
const RATE = 0.75;
/** Clock samples every half second from session second 0 to `until`, the audio clock running at RATE. */
const samples = (until: number): LogEvent[] =>
  Array.from({ length: until * 2 + 1 }, (_, i) => ({ t: i * 500, type: "clock" as const, at: (i / 2) * RATE, data: { wall: i / 2 } }));
const A = (wall: number) => wall * RATE;

describe("the audio clock against real time", () => {
  it("maps audio times to real time between samples", () => {
    const m = new ClockMap([
      { audio: 0, wall: 0 },
      { audio: 7.5, wall: 10 },
    ]);
    expect(m.rate).toBeCloseTo(0.75, 5);
    expect(m.toWall(3.75)).toBeCloseTo(5, 5);
    expect(m.between(1.5, 4.5)).toBeCloseTo(4, 5);
    // Outside the samples: the nearest offset, at real speed.
    expect(m.toWall(9.5)).toBeCloseTo(12, 5);
  });

  it("measures answers in real time when the session logged its clocks", () => {
    // Real time: the voice asks 10–13 s; the user starts at 14.6 s (1.6 s later) and talks until 22.6 s (8 s, 20 words).
    const events: LogEvent[] = [
      { t: 0, type: "note", data: { round: "game" } },
      ...samples(30),
      { t: 10_000, type: "ai_audio_start", at: A(10) },
      { t: 13_000, type: "ai_audio_end", at: A(13) },
      { t: 14_600, type: "response_start", at: A(14.6), data: { seconds: A(14.6) - A(13) } },
      { t: 14_600, type: "speech_start", at: A(14.6) },
      { t: 22_600, type: "speech_end", at: A(22.6) },
      { t: 20_000, type: "user_transcript", data: { text: Array(20).fill("word").join(" ") } },
      { t: 25_000, type: "ai_audio_start", at: A(25) },
      { t: 27_000, type: "ai_audio_end", at: A(27) },
    ];
    const log = events.sort((a, b) => a.t - b.t);
    const [a] = answersFromLog(log);
    expect(a.responseSec).toBeCloseTo(1.6, 3);
    expect(a.speechSec).toBeCloseTo(8, 3);
    expect(flowScore([a]).wpm).toBeCloseTo(150, 0);
    // Without the clock samples the same session read 1.2 s and 200 words a minute.
    const raw = answersFromLog(log.filter((e) => e.type !== "clock"));
    expect(raw[0].responseSec).toBeCloseTo(1.2, 3);
    expect(flowScore(raw).wpm).toBeCloseTo(200, 0);
  });

  it("measures the opener in real time from its logged span", () => {
    const log: LogEvent[] = [...samples(80), { t: 75_000, type: "opener", data: { seconds: 45, window: [51, 69], startAt: A(10), endAt: A(70) } }];
    expect(openerFromLog(log)?.seconds).toBeCloseTo(60, 3);
    expect(openerFromLog(log.filter((e) => e.type !== "clock"))?.seconds).toBe(45);
  });
});
