import { describe, expect, it } from "vitest";
import { buildIcs, parseSessionLink, sessionLink, warmupWindow } from "@/lib/calendar/ics";
import { estimateLiveSec, planSession } from "@/lib/conductor/plan";
import { DEFAULT_SETTINGS, sanitize } from "@/lib/settings";

const EVENT = Date.UTC(2026, 11, 3, 14, 30, 0);
const NOW = Date.UTC(2026, 11, 3, 9, 0, 0);

describe("Add to calendar", () => {
  it("starts length + 5 minutes ahead and ends 3 minutes before the event", () => {
    const ten = warmupWindow(10, EVENT);
    expect((EVENT - ten.startMs) / 60000).toBe(15);
    expect((EVENT - ten.endMs) / 60000).toBe(3);
    expect((EVENT - warmupWindow(15, EVENT).startMs) / 60000).toBe(20);
    expect((EVENT - warmupWindow(5, EVENT).startMs) / 60000).toBe(10);
  });

  it("writes a valid calendar file with UTC times, CRLF lines and a link back", () => {
    const ics = buildIcs({ mode: "interview", lengthMin: 10, eventStartsAtMs: EVENT, origin: "https://vocalwarmup.example/", nowMs: NOW });
    expect(ics.startsWith("BEGIN:VCALENDAR\r\n")).toBe(true);
    expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
    expect(ics).toContain("DTSTART:20261203T141500Z");
    expect(ics).toContain("DTEND:20261203T142700Z");
    expect(ics).toContain("DTSTAMP:20261203T090000Z");
    expect(ics).toContain("SUMMARY:Vocal Warmup: warm up for your interview");
    expect(ics.replace(/\r\n /g, "")).toContain("URL:https://vocalwarmup.example/?mode=interview&len=10&at=2026-12-03T14%3A30Z");
    expect(ics.split("\r\n").every((l) => new TextEncoder().encode(l).length <= 75)).toBe(true);
    expect(ics).not.toMatch(/[^\r]\n/);
  });

  it("is the same file for the same inputs", () => {
    const r = { mode: "exam" as const, lengthMin: 15 as const, eventStartsAtMs: EVENT, origin: "https://x.test", nowMs: NOW };
    expect(buildIcs(r)).toBe(buildIcs(r));
  });

  it("round-trips the link, and drops anything unexpected", () => {
    const link = sessionLink("https://x.test", { mode: "presentation", lengthMin: 15, atMs: EVENT });
    expect(parseSessionLink(new URL(link).search)).toEqual({ mode: "presentation", lengthMin: 15, atMs: EVENT });
    // Links made before the instant was carried still open.
    expect(parseSessionLink("?mode=presentation&len=15&at=09:05")).toEqual({ mode: "presentation", lengthMin: 15, at: "09:05" });
    expect(parseSessionLink("?mode=hack&len=7&at=25:99")).toEqual({});
    expect(parseSessionLink("?mode=quick")).toEqual({ mode: "quick" });
    expect(parseSessionLink("")).toEqual({});
  });
});

describe("live-minute estimate", () => {
  it("matches the conductor for a 10-minute Interview (about 8.4 live minutes)", () => {
    const plan = planSession({ mode: "interview", lengthMin: 10, eventStartsAtMs: null, nowMs: NOW });
    expect(estimateLiveSec(plan) / 60).toBeGreaterThan(8.2);
    expect(estimateLiveSec(plan) / 60).toBeLessThan(8.6);
  });

  it("is zero for an extra speed round (no live voice)", () => {
    const plan = planSession({ mode: "interview", lengthMin: 10, eventStartsAtMs: null, nowMs: NOW, only: { round: "speed", sec: 120 } });
    expect(estimateLiveSec(plan)).toBe(0);
  });
});

describe("settings", () => {
  it("falls back to defaults for anything unexpected", () => {
    expect(sanitize(null)).toEqual(DEFAULT_SETTINGS);
    expect(sanitize({ voice: "robot", captions: "yes", dailyCapMin: -4, budget: 1 })).toEqual(DEFAULT_SETTINGS);
    expect(sanitize({ voice: "vesper", captions: true, chimes: false, hideScore: true, dailyCapMin: 40, budget: true, proof: true })).toEqual({
      voice: "vesper", captions: true, chimes: false, hideScore: true, dailyCapMin: 40, budget: true, proof: true,
      // The look wasn't given: it keeps its defaults.
      palette: "violet", edge: "ripple", chimeTone: "bell",
    });
    expect(sanitize({}).proof).toBe(false);
  });
});
