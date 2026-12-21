import type { ExportedSession } from "@/lib/check/session";
import type { Mode } from "@/lib/conductor/plan";
import type { LogEvent } from "@/lib/events/log";
import { timelineOf } from "@/lib/events/timeline";

/**
 * A session's log built the way the app writes it: clock samples every half
 * second, detector events announced a little after the sound with its audio
 * time, transcript pieces, round notes and Game speed steps. Times are in
 * session seconds; the log itself is in milliseconds. The same log gives the
 * scorer its input and, as a timeline, the checker's.
 */
export interface LogSpec {
  mode?: Mode;
  /** Audio seconds per real second (1 when the audio clock is healthy). */
  rate?: number;
  rounds: [id: string, start: number, plannedSec: number, resumed?: boolean][];
  handovers?: [id: string, t: number][];
  /** The partner's sounds: start, end, words, whether it asked something. */
  ai: [start: number, end: number, words: number, q: boolean][];
  /** The user's speech: start, end, words. */
  user: [start: number, end: number, words: number][];
  /** Measured answers: the onset, or the onset and how long after the partner stopped. */
  responses?: (number | [onset: number, seconds: number])[];
  steps?: [t: number, data: Record<string, number | boolean | string>][];
  notes?: [t: number, data: Record<string, number | boolean | string>][];
  end: number;
  plannedSec?: number;
}

export function buildLog(spec: LogSpec): LogEvent[] {
  const rate = spec.rate ?? 1;
  const audio = (t: number) => t * rate;
  const ev: LogEvent[] = [];
  const add = (t: number, type: LogEvent["type"], data?: LogEvent["data"], at?: number) => ev.push({ t: Math.round(t * 1000), type, ...(data ? { data } : {}), ...(at !== undefined ? { at } : {}) });
  for (let t = 0.5; t < spec.end; t += 0.5) add(t, "clock", { wall: 1000 + t }, audio(t));
  for (const [s, e, words, q] of spec.ai) {
    add(s + 0.06, "ai_audio_start", undefined, audio(s));
    add(e - 0.2, "ai_transcript", { words, q });
    add(e + 0.35, "ai_audio_end", undefined, audio(e));
  }
  for (const [s, e, words] of spec.user) {
    add(s + 0.1, "speech_start", undefined, audio(s));
    if (words) add(e + 0.3, "user_transcript", { text: Array.from({ length: words }, () => "word").join(" ") });
    add(e + 0.5, "speech_end", undefined, audio(e));
  }
  for (const r of spec.responses ?? []) {
    const [onset, seconds] = typeof r === "number" ? [r, 1] : r;
    add(onset + 0.1, "response_start", { seconds: seconds * rate }, audio(onset));
  }
  for (const [id, start, plannedSec, resumed] of spec.rounds) add(start, "note", { round: id, index: 0, plannedSec, resumed: !!resumed });
  for (const [id, t] of spec.handovers ?? []) add(t, "note", { handover: id, next: "lockin" });
  for (const [t, data] of spec.steps ?? []) add(t, "game", data);
  for (const [t, data] of spec.notes ?? []) add(t, "note", data);
  add(spec.end, "note", { finished: "time", plannedSec: spec.plannedSec ?? 300, ranSec: spec.plannedSec ?? 300 });
  // Same order as a log: by time, a round's note before what happens in it.
  return ev.sort((a, b) => a.t - b.t || (a.type === "note" ? -1 : b.type === "note" ? 1 : 0));
}

/** The same session as "Download my numbers" exports it. */
export function exported(log: LogEvent[], spec: LogSpec): ExportedSession {
  const planned = spec.plannedSec ?? 300;
  return { mode: spec.mode ?? "quick", lengthMin: 5, startedAt: "2026-01-01T10:00:00.000Z", plannedSec: planned, ranSec: planned, reason: "time", timeline: timelineOf(log), kind: "warmup" };
}

/** A speaker who keeps going, with a half-second breath every eight seconds or so. */
export function talk(from: number, to: number): [number, number, number][] {
  const out: [number, number, number][] = [];
  for (let s = from; s < to; s += 8.5) out.push([s, Math.min(s + 8, to), 20]);
  return out;
}
