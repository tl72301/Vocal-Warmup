import { END_BEFORE_EVENT_SEC, MODES, type LengthMin, type Mode } from "@/lib/conductor/plan";

/**
 * "Add to calendar". A calendar entry timed so the
 * warm-up ends 3 minutes before the event with 2 minutes to spare for the mic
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
}

export function warmupWindow(lengthMin: number, eventStartsAtMs: number): { startMs: number; endMs: number } {
  const endMs = eventStartsAtMs - END_BEFORE_EVENT_SEC * 1000;
  return { startMs: endMs - (lengthMin + SPARE_MIN) * 60_000, endMs };
}

/** "14:30" in the user's local time, for the link back. */
export function localHHMM(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function sessionLink(origin: string, o: { mode: Mode; lengthMin: number; at: string }): string {
  const q = new URLSearchParams({ mode: o.mode, len: String(o.lengthMin), at: o.at });
  return `${origin.replace(/\/$/, "")}/?${q.toString()}`;
}

/** Read a link back. Anything unexpected is dropped rather than trusted. */
export function parseSessionLink(search: string): { mode?: Mode; lengthMin?: LengthMin; at?: string } {
  const q = new URLSearchParams(search);
  const out: { mode?: Mode; lengthMin?: LengthMin; at?: string } = {};
  const mode = q.get("mode");
  if (mode && MODES.some((m) => m.id === mode)) out.mode = mode as Mode;
  const len = Number(q.get("len"));
  if (len === 5 || len === 10 || len === 15) out.lengthMin = len;
  const at = q.get("at");
  if (at && /^([01]\d|2[0-3]):[0-5]\d$/.test(at)) out.at = at;
  return out;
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
  const { startMs, endMs } = warmupWindow(r.lengthMin, r.eventStartsAtMs);
  const event = MODES.find((m) => m.id === r.mode)?.event ?? "event";
  const link = sessionLink(r.origin, { mode: r.mode, lengthMin: r.lengthMin, at: localHHMM(r.eventStartsAtMs) });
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
    `DESCRIPTION:${esc(`A ${r.lengthMin}-minute voice warm-up that ends 3 minutes before your ${event}.\nOpen it here: ${link}`)}`,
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
