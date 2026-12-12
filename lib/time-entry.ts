/**
 * A typed start time, read forgivingly: "2:30", "2.30 pm", "230", "14:30",
 * "2pm". Returns the next moment that clock time comes around (today, or
 * tomorrow if it has passed), or null when it isn't a time. With no am/pm and
 * an hour of 1–12, the nearer of the two is meant: Vocal Warmup is for what's
 * coming up soon. Pure.
 */
export function parseTimeEntry(text: string, nowMs: number): number | null {
  const m = /^\s*(\d{1,2})(?:\s*[:.h]?\s*(\d{2}))?\s*(a\.?m?\.?|p\.?m?\.?)?\s*$/i.exec(text);
  if (!m) return null;
  let h = Number(m[1]);
  const min = m[2] === undefined ? 0 : Number(m[2]);
  const half = m[3]?.[0]?.toLowerCase();
  if (min > 59 || h > 23 || (half && (h < 1 || h > 12))) return null;
  const at = (hour: number) => {
    const d = new Date(nowMs);
    d.setHours(hour, min, 0, 0);
    // A minute ago is "now", not tomorrow.
    if (d.getTime() < nowMs - 60_000) d.setDate(d.getDate() + 1);
    return d.getTime();
  };
  if (half) {
    if (half === "p" && h < 12) h += 12;
    if (half === "a" && h === 12) h = 0;
    return at(h);
  }
  if (h === 0 || h > 12) return at(h);
  // "2:30" with no am or pm: whichever comes first from now.
  return Math.min(at(h % 12), at((h % 12) + 12));
}

/** Vocal Warmup is for what's coming up soon: a start time no further ahead than this. */
export const MAX_AHEAD_MS = 12 * 3600_000;

/** Why a typed start time can't be used, or null when it can. */
export function timeEntryProblem(text: string, nowMs: number): "not_a_time" | "too_far" | null {
  const t = parseTimeEntry(text, nowMs);
  if (t === null) return "not_a_time";
  return t - nowMs > MAX_AHEAD_MS ? "too_far" : null;
}

/** "In 15 min": that long from now, to the minute (a quick pick keeps its interval; ± then moves in 5-minute steps). */
export function quickStartAt(min: number, nowMs: number): number {
  return Math.round((nowMs + min * 60_000) / 60_000) * 60_000;
}
