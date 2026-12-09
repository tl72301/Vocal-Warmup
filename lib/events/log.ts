/**
 * The event log. Every measurable moment becomes a timestamped event, and
 * scoring reads only this log, so a recorded session can be replayed through
 * the scorer in tests.
 *
 * `t` is milliseconds on the session clock (performance.now() based).
 * `at`, when present, is the exact audio-clock time in seconds (AudioContext
 * time) for events measured from audio samples.
 */

export type LogEventType =
  | "session_start"
  | "voice_connected"
  | "voice_closed"
  | "ai_audio_start"
  | "ai_audio_end"
  | "speech_start"
  | "speech_end"
  | "response_start"
  | "interruption"
  | "voice_yield"
  | "server_event"
  | "first_sound"
  | "ai_transcript"
  | "user_transcript"
  | "usage"
  | "drill"
  | "sprint_result"
  | "opener"
  | "game"
  | "key_points"
  | "proof_trial"
  | "proof_result"
  | "error"
  /** Both clocks at once (audio time in `at`, session seconds in data.wall): see lib/audio/clock.ts. */
  | "clock"
  | "note";

export interface LogEvent {
  t: number;
  type: LogEventType;
  at?: number;
  data?: Record<string, unknown>;
}

export class EventLog {
  readonly events: LogEvent[] = [];
  private listeners = new Set<(e: LogEvent) => void>();

  constructor(private readonly now: () => number) {}

  add(type: LogEventType, data?: Record<string, unknown>, at?: number): LogEvent {
    const e: LogEvent = { t: this.now(), type, ...(at !== undefined ? { at } : {}), ...(data ? { data } : {}) };
    this.events.push(e);
    for (const l of this.listeners) l(e);
    return e;
  }

  subscribe(fn: (e: LogEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  toJSON(): LogEvent[] {
    return this.events;
  }
}

/** One monotonic clock for the whole session. */
export function sessionClock(): () => number {
  const t0 = performance.now();
  return () => performance.now() - t0;
}
