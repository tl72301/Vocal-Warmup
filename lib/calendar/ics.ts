import { END_BEFORE_EVENT_SEC, MODES, type LengthMin, type Mode } from "@/lib/conductor/plan";

/**
 * "Add to calendar". A calendar entry timed so the
 * warm-up aims to end about 3 minutes before the event with 2 minutes to spare for the mic
 * check: it starts length + 5 minutes ahead (15 for a 10-minute session, 20
 * for a 15-minute one) and links back with mode, length and time filled in.
 * Pure: the same inputs always give the same file.
 */

/** Minutes for the mic check before the session itself. */
export const SPARE_MIN = 2;

export interface CalendarRequest {
  mode: Mode;
  lengthMin: LengthMin;
  eventStartsAtMs: number;
  /** Where the app lives, e.g. https://example.com */
  origin: string;
  /** When the file is made (DTSTAMP). */
  nowMs: number;
  /** Proof mode: the plan has its two one-minute number checks as well. */
  proof?: boolean;
}

/** Proof mode adds a one-minute number check before the first round and after Lock in. */
const PROOF_EXTRA_MIN = 2;

export function warmupWindow(lengthMin: number, eventStartsAtMs: number, o: { proof?: boolean } = {}): { startMs: number; endMs: number } {
  const endMs = eventStartsAtMs - END_BEFORE_EVENT_SEC * 1000;
  return { startMs: endMs - (lengthMin + (o.proof ? PROOF_EXTRA_MIN : 0) + SPARE_MIN) * 60_000, endMs };
}

/**
 * The link back carries the event's instant (UTC, to the minute), so it means the same
 * moment after midnight or in another time zone. Older links carried a local "HH:MM".
 */
const instant = (ms: number) => new Date(ms).toISOString().replace(/:\d\d\.\d{3}Z$/, "Z");

export function sessionLink(origin: string, o: { mode: Mode; lengthMin: number; atMs: number }): string {
  const q = new URLSearchParams({ mode: o.mode, len: String(o.lengthMin), at: instant(o.atMs) });
  return `${origin.replace(/\/$/, "")}/?${q.toString()}`;
}

export interface SessionLink {
  mode?: Mode;
  lengthMin?: LengthMin;
  /** The event's instant (current links). */
  atMs?: number;
  /** A local clock time (older links). */
  at?: string;
}

/** Read a link back. Anything unexpected is dropped rather than trusted. */
export function parseSessionLink(search: string): SessionLink {
  const q = new URLSearchParams(search);
  const out: SessionLink = {};
  const mode = q.get("mode");
  if (mode && MODES.some((m) => m.id === mode)) out.mode = mode as Mode;
  const len = Number(q.get("len"));
  if (len === 5 || len === 10 || len === 15) out.lengthMin = len;
  const at = q.get("at");
  if (at && /^\d{4}-\d\d-\d\dT\d\d:\d\dZ$/.test(at) && Number.isFinite(Date.parse(at))) out.atMs = Date.parse(at);
  else if (at && /^([01]\d|2[0-3]):[0-5]\d$/.test(at)) out.at = at;
  return out;
}

/** An old link's clock time that passed within this long is that event, now over (not tomorrow's). */
const LEGACY_PASSED_MS = 60 * 60_000;

/**
 * The start time a link sets, given the time now. A time already past sets nothing and says so
 * (`expired`), so Home can tell the user rather than plan for a moment that has gone.
 */
export function linkedEventAt(link: SessionLink, nowMs: number): { eventAt: number | null; expired: boolean } {
  let t: number | null = null;
  if (link.atMs !== undefined) t = link.atMs;
  else if (link.at) {
    const [h, m] = link.at.split(":").map(Number);
    const d = new Date(nowMs);
    d.setHours(h, m, 0, 0);
    // An 11:55 pm visit for a 12:05 am start means tomorrow; a time that just passed is that event, over.
    if (d.getTime() < nowMs - LEGACY_PASSED_MS) d.setDate(d.getDate() + 1);
    t = d.getTime();
  }
  if (t === null) return { eventAt: null, expired: false };
  return t > nowMs ? { eventAt: t, expired: false } : { eventAt: null, expired: true };
}

/** The calendar entry's reminder fires when the warm-up should start: offer it only while that is still ahead. */
export function calendarReminderOk(lengthMin: number, eventStartsAtMs: number, nowMs: number, o: { proof?: boolean } = {}): boolean {
  return warmupWindow(lengthMin, eventStartsAtMs, o).startMs > nowMs;
}

const utc = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
const esc = (t: string) => t.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/,/g, "\\,").replace(/;/g, "\;");

/** Lines longer than 75 octets are folded (RFC 5545 §3.1). */
function fold(line: string): string {
  const out: string[] = [];
  let rest = line;
  while (new TextEncoder().encode(rest).length > 75) {
    let cut = 75;
    while (new TextEncoder().encode(rest.slice(0, cut)).length > 75) cut--;
    out.push(rest.slice(0, cut));
    rest = " " + rest.slice(cut);
  }
  out.push(rest);
  return out.join("\r\n");
}

export function buildIcs(r: CalendarRequest): string {
  const { startMs, endMs } = warmupWindow(r.lengthMin, r.eventStartsAtMs, { proof: r.proof });
  const event = MODES.find((m) => m.id === r.mode)?.event ?? "event";
  const link = sessionLink(r.origin, { mode: r.mode, lengthMin: r.lengthMin, atMs: r.eventStartsAtMs });
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Vocal Warmup//Warm-up//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:vocal-warmup-${r.mode}-${utc(r.eventStartsAtMs)}@vocal-warmup`,
    `DTSTAMP:${utc(r.nowMs)}`,
    `DTSTART:${utc(startMs)}`,
    `DTEND:${utc(endMs)}`,
    `SUMMARY:${esc(`Vocal Warmup: warm up for your ${event}`)}`,
    `DESCRIPTION:${esc(`A ${r.lengthMin}-minute voice warm-up that aims to finish about 3 minutes before your ${event}.\nOpen it here: ${link}`)}`,
    `URL:${link}`,
    "BEGIN:VALARM",
    "ACTION:DISPLAY",
    `DESCRIPTION:${esc("Time to warm up")}`,
    "TRIGGER:PT0M",
    "END:VALARM",
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  return lines.map(fold).join("\r\n") + "\r\n";
}

export function downloadIcs(r: CalendarRequest): void {
  const blob = new Blob([buildIcs(r)], { type: "text/calendar;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `vocal-warmup-${r.mode}.ics`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
