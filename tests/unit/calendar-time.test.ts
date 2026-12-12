import { describe, expect, it } from "vitest";
import { buildIcs, calendarReminderOk, linkedEventAt, parseSessionLink, sessionLink, warmupWindow } from "@/lib/calendar/ics";
import { quickStartAt, timeEntryProblem } from "@/lib/time-entry";

/**
 * Setup's times agree with the calendar: a link carries the event's instant (so midnight and a
 * time-zone change survive it), old "HH:MM" links still open, and a quick start keeps its interval.
 */

const at = (iso: string) => new Date(iso).getTime();

describe("calendar link back", () => {
  it("carries the event's absolute instant", () => {
    const event = at("2026-12-13T00:05:00Z");
    const link = sessionLink("https://x.test", { mode: "quick", lengthMin: 5, atMs: event });
    const parsed = parseSessionLink(new URL(link).search);
    expect(parsed.atMs).toBe(event);
    expect(linkedEventAt(parsed, at("2026-12-12T23:55:00Z"))).toEqual({ eventAt: event, expired: false });
  });

  it("an event at 12:05 am opened at 11:55 pm the night before is tomorrow, not 24 hours ago", () => {
    const event = at("2026-12-13T00:05:00Z");
    const ics = buildIcs({ mode: "quick", lengthMin: 5, eventStartsAtMs: event, origin: "https://x.test", nowMs: at("2026-12-12T20:00:00Z") });
    const url = /URL:(.*)/.exec(ics.replace(/\r\n /g, ""))![1];
    const r = linkedEventAt(parseSessionLink(new URL(url).search), at("2026-12-12T23:55:00Z"));
    expect(r.eventAt).toBe(event);
  });

  it("survives a time-zone change: the same instant, wherever it's opened", () => {
    const event = at("2026-12-12T15:30:00Z");
    const link = sessionLink("https://x.test", { mode: "exam", lengthMin: 10, atMs: event });
    // Whatever the device's zone, an instant parses to itself.
    expect(parseSessionLink(new URL(link).search).atMs).toBe(event);
  });

  it("an expired link says so and sets no time", () => {
    const event = at("2026-12-12T09:00:00Z");
    const link = sessionLink("https://x.test", { mode: "exam", lengthMin: 10, atMs: event });
    expect(linkedEventAt(parseSessionLink(new URL(link).search), at("2026-12-12T09:20:00Z"))).toEqual({ eventAt: null, expired: true });
  });

  it("old HH:MM links still open: the next time that clock time comes round, or expired if it just passed", () => {
    const now = new Date(2026, 11, 12, 23, 55).getTime();
    const r = linkedEventAt(parseSessionLink("?mode=quick&len=5&at=00:05"), now);
    expect(r.eventAt).toBe(new Date(2026, 11, 13, 0, 5).getTime());
    const late = linkedEventAt(parseSessionLink("?mode=quick&len=5&at=23:30"), now);
    expect(late).toEqual({ eventAt: null, expired: true });
  });

  it("anything unexpected is dropped", () => {
    expect(parseSessionLink("?at=not-a-time")).toEqual({});
    expect(parseSessionLink("?at=99999999999999999")).toEqual({});
  });
});

describe("calendar reminder", () => {
  it("is offered only when the warm-up's start (the reminder) is still ahead", () => {
    const now = at("2026-12-12T10:00:00Z");
    // A 5-minute warm-up needs its entry 10 minutes before the event.
    expect(calendarReminderOk(5, at("2026-12-12T10:11:00Z"), now)).toBe(true);
    expect(calendarReminderOk(5, at("2026-12-12T10:09:00Z"), now)).toBe(false);
  });
});

describe("quick start times", () => {
  it("'In 15 min' is 15 minutes from now (to the minute), not rounded to a 5-minute mark", () => {
    const now = at("2026-12-12T10:03:20Z");
    expect(quickStartAt(15, now)).toBe(at("2026-12-12T10:18:00Z"));
  });
});

describe("typed start times", () => {
  it("says what's wrong: not a time, or not coming up soon", () => {
    const now = new Date(2026, 11, 12, 9, 0).getTime();
    expect(timeEntryProblem("lunch", now)).toBe("not_a_time");
    expect(timeEntryProblem("2:30 pm", now)).toBeNull();
    // 8:30 am already passed today: tomorrow is more than 12 hours away.
    expect(timeEntryProblem("8:30 am", now)).toBe("too_far");
  });
});

describe("Proof mode in the calendar", () => {
  it("a Proof plan starts its reminder two minutes earlier: both checks and the mic check fit", () => {
    const event = Date.UTC(2026, 11, 3, 15, 0);
    const plain = warmupWindow(5, event);
    const proof = warmupWindow(5, event, { proof: true });
    expect(proof.endMs).toBe(plain.endMs);
    expect(plain.startMs - proof.startMs).toBe(2 * 60_000);
    const ics = buildIcs({ mode: "quick", lengthMin: 5, eventStartsAtMs: event, origin: "https://example.test", nowMs: event - 3600_000, proof: true });
    expect(ics).toMatch(/DTSTART:20261203T144800Z/);
    // A reminder that would already have started is refused.
    expect(calendarReminderOk(5, event, proof.startMs + 1000, { proof: true })).toBe(false);
    expect(calendarReminderOk(5, event, proof.startMs - 1000, { proof: true })).toBe(true);
  });
});
