/**
 * The audio clock against real time. Every timing in Vocal Warmup is read on
 * the AudioContext's sample clock, which should run at real time. On one real
 * laptop it ran 10–25% slow whenever the live voice was connected
 * (and at real time while it was away), so every duration read short: answers
 * looked faster and pace read about 200 words a minute.
 *
 * The session logs a sample of both clocks every half second ("clock" events:
 * `at` = audio time just processed, `data.wall` = session seconds when it
 * arrived). Durations are then measured in real time by mapping audio times
 * through those samples. Pure.
 */

export interface ClockSample {
  audio: number;
  wall: number;
}

/** How often the session samples the two clocks. */
export const CLOCK_SAMPLE_SEC = 0.5;

export class ClockMap {
  private readonly s: ClockSample[];

  constructor(samples: readonly ClockSample[]) {
    // Keep them in audio order, one per audio time, wall never going backwards.
    const sorted = [...samples].sort((a, b) => a.audio - b.audio);
    const out: ClockSample[] = [];
    for (const x of sorted) {
      const last = out[out.length - 1];
      if (last && x.audio <= last.audio) continue;
      out.push(last && x.wall < last.wall ? { audio: x.audio, wall: last.wall } : x);
    }
    this.s = out;
  }

  get size(): number {
    return this.s.length;
  }

  /** Audio seconds per real second over the samples (1 when healthy). */
  get rate(): number | null {
    if (this.s.length < 2) return null;
    const a = this.s[0];
    const b = this.s[this.s.length - 1];
    return b.wall > a.wall ? (b.audio - a.audio) / (b.wall - a.wall) : null;
  }

  /** An audio time as real (session) time: interpolated between samples, offset-held outside them. */
  toWall(audio: number): number {
    const s = this.s;
    if (!s.length) return audio;
    if (audio <= s[0].audio) return s[0].wall - (s[0].audio - audio);
    const last = s[s.length - 1];
    if (audio >= last.audio) return last.wall + (audio - last.audio);
    let lo = 0;
    let hi = s.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (s[mid].audio <= audio) lo = mid;
      else hi = mid;
    }
    const a = s[lo];
    const b = s[hi];
    return a.wall + ((audio - a.audio) / (b.audio - a.audio)) * (b.wall - a.wall);
  }

  /** Real seconds between two audio times. */
  between(fromAudio: number, toAudio: number): number {
    return this.toWall(toAudio) - this.toWall(fromAudio);
  }
}
