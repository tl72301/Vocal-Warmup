/**
 * Speech detectors. Pure logic with no browser APIs, so they run the same in
 * the app, in unit tests and when replaying a recorded session.
 *
 * All times are seconds on the audio sample clock (AudioContext time).
 */

export interface EnergyFrame {
  /** Start of the 10 ms frame. */
  t: number;
  /** RMS of the microphone over the frame (linear, full scale = 1). */
  mic: number;
  /** RMS of the microphone above ~2.5 kHz (fricatives). Optional in old traces. */
  micHi?: number;
  /** RMS of the AI voice as played on this device. */
  ai: number;
  micPk: number;
  aiPk: number;
  micHit: number;
  aiHit: number;
}

export const ENERGY_FRAME_SEC = 0.01;
export const VAD_FRAME_SEC = 512 / 16000; // 32 ms

export const toDb = (rms: number) => 20 * Math.log10(Math.max(rms, 1e-9));

export type DetectorEvent =
  | { type: "ai_audio_start"; at: number }
  | { type: "ai_audio_end"; at: number; startedAt: number }
  | { type: "speech_start"; at: number; confirmedAt: number }
  | { type: "speech_end"; at: number; startedAt: number };

/* ------------------------------------------------------------------ */
/* AI voice: when does the question audio actually stop on this device */
/* ------------------------------------------------------------------ */

export interface AiTrackerOptions {
  /** Floor for the activity threshold, dBFS. */
  minThresholdDb: number;
  /** Ceiling for the activity threshold, dBFS. */
  maxThresholdDb: number;
  /** Threshold sits this far below the running loud-speech level. */
  dynamicRangeDb: number;
  /** A segment must hold this much activity to count (drops clicks, breaths). */
  minSegmentSec: number;
  /** Silence needed before a segment is declared over. Ends are back-dated. */
  hangoverSec: number;
}

export const DEFAULT_AI_TRACKER: AiTrackerOptions = {
  minThresholdDb: -60,
  maxThresholdDb: -42,
  dynamicRangeDb: 35,
  minSegmentSec: 0.06,
  hangoverSec: 0.35,
};

export interface AiSegment {
  start: number;
  /** End of the last active frame. */
  end: number;
}

/**
 * Tracks the AI voice from the local playback signal. The end of a segment is
 * the end of its last frame above threshold, so the hangover only delays when
 * we *announce* the end, never the measured time.
 */
export class AiSpeechTracker {
  readonly opts: AiTrackerOptions;
  private loudRef = -20; // running estimate of loud AI speech level, dB
  private open: { start: number; lastActive: number; activeSec: number; confirmed: boolean } | null = null;
  readonly segments: AiSegment[] = [];
  private lastFrameEnd = 0;

  constructor(opts: Partial<AiTrackerOptions> = {}) {
    this.opts = { ...DEFAULT_AI_TRACKER, ...opts };
  }

  thresholdDb(): number {
    const { minThresholdDb, maxThresholdDb, dynamicRangeDb } = this.opts;
    return Math.min(maxThresholdDb, Math.max(minThresholdDb, this.loudRef - dynamicRangeDb));
  }

  push(f: EnergyFrame): DetectorEvent[] {
    const out: DetectorEvent[] = [];
    const db = toDb(f.ai);
    const end = f.t + ENERGY_FRAME_SEC;
    this.lastFrameEnd = end;
    const active = db > this.thresholdDb();

    if (active) {
      // Slow-moving reference for "loud" AI speech (rises fast, falls slowly).
      this.loudRef = db > this.loudRef ? this.loudRef + 0.2 * (db - this.loudRef) : this.loudRef + 0.002 * (db - this.loudRef);
      if (!this.open) {
        this.open = { start: f.t, lastActive: end, activeSec: ENERGY_FRAME_SEC, confirmed: false };
      } else {
        this.open.lastActive = end;
        this.open.activeSec += ENERGY_FRAME_SEC;
      }
      if (!this.open.confirmed && this.open.activeSec >= this.opts.minSegmentSec) {
        this.open.confirmed = true;
        out.push({ type: "ai_audio_start", at: this.open.start });
      }
    } else if (this.open && end - this.open.lastActive >= this.opts.hangoverSec) {
      if (this.open.confirmed) {
        const seg = { start: this.open.start, end: this.open.lastActive };
        this.segments.push(seg);
        out.push({ type: "ai_audio_end", at: seg.end, startedAt: seg.start });
      }
      this.open = null;
    }
    return out;
  }

  /** Is the AI audibly speaking (confirmed segment, within the hangover)? */
  isSpeaking(): boolean {
    return !!this.open?.confirmed;
  }

  /**
   * Where the AI stood at time `t`: still talking (overlap), or the end of the
   * most recent confirmed segment before `t`.
   */
  stateAt(t: number): { overlapping: boolean; lastEnd: number | null; lastStart: number | null } {
    const o = this.open;
    if (o?.confirmed && o.lastActive > t && o.start <= t) return { overlapping: true, lastEnd: null, lastStart: o.start };
    // An open confirmed segment that went quiet before t has, for t, ended.
    if (o?.confirmed && o.lastActive <= t) return { overlapping: false, lastEnd: o.lastActive, lastStart: o.start };
    for (let i = this.segments.length - 1; i >= 0; i--) {
      const s = this.segments[i];
      if (s.start <= t) {
        if (s.end > t) return { overlapping: true, lastEnd: null, lastStart: s.start };
        return { overlapping: false, lastEnd: s.end, lastStart: s.start };
      }
    }
    return { overlapping: false, lastEnd: null, lastStart: null };
  }

  /** First confirmed AI audio start at or after t (for time-to-first-sound). */
  firstStartAfter(t: number): AiSegment | null {
    for (const s of this.segments) if (s.start >= t) return s;
    if (this.open?.confirmed && this.open.start >= t) return { start: this.open.start, end: this.open.lastActive };
    return null;
  }

  /** First confirmed AI segment still sounding at t or starting after it: where the AI's turn after t began. */
  firstSoundingAfter(t: number): AiSegment | null {
    for (const s of this.segments) if (s.end > t) return s;
    if (this.open?.confirmed && this.open.lastActive > t) return { start: this.open.start, end: this.open.lastActive };
    return null;
  }

  get now(): number {
    return this.lastFrameEnd;
  }
}

/* ------------------------------------------------------------------ */
/* User speech: Silero decides *that* speech started; energy says *when* */
/* ------------------------------------------------------------------ */

export interface SpeechDetectorOptions {
  /** Silero probability that counts as speech. */
  positiveThreshold: number;
  /** Silero probability below which speech is over. */
  negativeThreshold: number;
  /** Consecutive positive, foreground frames needed to confirm speech (32 ms each). */
  minSpeechFrames: number;
  /**
   * Or: this many consecutive foreground frames whose average probability
   * reaches `averageThreshold`. Hums and hesitations ("hmm") waver around 0.4.
   */
  averageFrames: number;
  averageThreshold: number;
  /** Silence before speech is declared over. */
  redemptionSec: number;
  /**
   * Foreground gate: the user's own voice must sit this far above the median
   * background level. Background talk (a café, a hallway) is speech to Silero
   * but stays near the background level, so it never starts a turn.
   */
  foregroundMarginDb: number;
  /**
   * The onset walk-back stops when energy falls within this of the background.
   * In steady noise (a fan, pink noise) this is the minimum; in fluctuating
   * noise (talk) it widens with the noise's own spread.
   */
  onsetMarginDb: number;
  /** Upper bound for the adaptive walk-back margin. */
  maxOnsetMarginDb: number;
  /** Never trust energy below this level. */
  absoluteFloorDb: number;
  /** How long a window of background we keep, seconds. */
  backgroundSec: number;
  /**
   * Minimum statistics: the quietest moment in this window, plus a small bias,
   * bounds the background from below even while speech is (wrongly) in
   * progress, so a talker who starts up nearby cannot lock the detector on.
   */
  minStatSec: number;
  minStatBiasDb: number;
  /**
   * The background is also at least this percentile of *all* recent audio,
   * speech included. Steady talk around the user drags it up to the talk's own
   * level; the user's speech, full of gaps between syllables, does not.
   */
  allAudioPercentile: number;
  /** Continuing speech needs this much less margin than starting it (hysteresis). */
  continueHysteresisDb: number;
  /**
   * Soft starts: a quieter voiced burst ("um", a whispered first word) up to
   * this long before confirmed speech is part of the same answer.
   */
  mergeGapSec: number;
  /** Look back no further than this for a soft start. */
  maxLookBackSec: number;
  /** A soft-start burst needs to stand out (on the continuing margin) at least this long... */
  minBurstSec: number;
  /** ...must peak this far above the background (background talk never does)... */
  burstPeakMarginDb: number;
  /** The fricative band counts toward an onset this far above its own background. */
  hiBandMarginDb: number;
  /** ...and at least this Silero probability somewhere inside it. */
  burstMinProb: number;
}

/** How much of a 10 ms energy frame must lie inside a VAD frame to count toward it. */
const MIN_OVERLAP_SEC = 0.0005;

export const DEFAULT_SPEECH_DETECTOR: SpeechDetectorOptions = {
  positiveThreshold: 0.5,
  negativeThreshold: 0.3,
  minSpeechFrames: 3,
  averageFrames: 6,
  averageThreshold: 0.35,
  redemptionSec: 0.6,
  foregroundMarginDb: 14,
  onsetMarginDb: 3,
  maxOnsetMarginDb: 9,
  absoluteFloorDb: -62,
  backgroundSec: 4,
  minStatSec: 3,
  minStatBiasDb: 3,
  allAudioPercentile: 0.3,
  continueHysteresisDb: 4,
  mergeGapSec: 0.8,
  maxLookBackSec: 1.5,
  minBurstSec: 0.08,
  burstPeakMarginDb: 15,
  hiBandMarginDb: 8,
  burstMinProb: 0.05,
};

interface VadFrame {
  t: number;
  p: number;
}

/**
 * User speech onset and end.
 *
 * - Silero (32 ms frames) says whether a frame is speech.
 * - The foreground gate says whether it is *this person's* speech: energy well
 *   above the running background level.
 * - The 10 ms energy track then pins the onset: walk back from the first
 *   foreground frame while energy stays above the background, and pull in a
 *   soft start ("um", a quiet first word) that came just before.
 */
export class SpeechDetector {
  readonly opts: SpeechDetectorOptions;
  private energy: EnergyFrame[] = [];
  private background: number[] = [];
  private bgCache: { at: number; median: number; p90: number } = { at: -1, median: -120, p90: -120 };
  private vad: VadFrame[] = [];
  private smoothDb = -100;
  private minWindow: number[] = [];
  private allWindow: number[] = [];
  private allCache: { n: number; value: number } = { n: -1, value: -100 };
  // High band (fricatives): its own background, from all recent audio.
  private hiWindow: number[] = [];
  private hiCache: { n: number; value: number } = { n: -1, value: -100 };
  private inSpeech = false;
  private speechStart = 0;
  private lastSpeechFrameEnd = 0;
  private lastSpeechEnd = -Infinity;
  private run = 0;
  private fgRun = 0;

  constructor(opts: Partial<SpeechDetectorOptions> = {}) {
    this.opts = { ...DEFAULT_SPEECH_DETECTOR, ...opts };
  }

  private bgStats(): { median: number; p90: number } {
    const n = this.background.length;
    if (n < 20) {
      const floor = this.opts.absoluteFloorDb - this.opts.foregroundMarginDb;
      return { median: floor, p90: floor };
    }
    if (this.bgCache.at < 0) {
      const s = [...this.background].sort((a, b) => a - b);
      this.bgCache = { at: n, median: s[Math.floor(n / 2)], p90: s[Math.floor(n * 0.9)] };
    }
    return this.bgCache;
  }

  private minStatDb(): number {
    let m = Infinity;
    for (const v of this.minWindow) if (v < m) m = v;
    return m === Infinity ? -100 : m;
  }

  private allAudioDb(): number {
    if (this.allCache.n < 0) {
      const n = this.allWindow.length;
      if (n < 50) return -100;
      const s = [...this.allWindow].sort((a, b) => a - b);
      this.allCache = { n, value: s[Math.floor(n * this.opts.allAudioPercentile)] };
    }
    return this.allCache.value;
  }

  /** The background level, dB: recent non-speech median, bounded below by minimum statistics and all-audio level. */
  backgroundDb(): number {
    return Math.max(this.bgStats().median, this.minStatDb() + this.opts.minStatBiasDb, this.allAudioDb());
  }

  foregroundDb(): number {
    return Math.max(this.opts.absoluteFloorDb, this.backgroundDb() + this.opts.foregroundMarginDb);
  }

  onsetThresholdDb(): number {
    const { median, p90 } = this.bgStats();
    const margin = Math.min(this.opts.maxOnsetMarginDb, Math.max(this.opts.onsetMarginDb, p90 - median));
    return Math.max(this.opts.absoluteFloorDb, this.backgroundDb() + margin);
  }

  pushEnergy(f: EnergyFrame): void {
    this.energy.push(f);
    // ~50 ms smoothing, then a running minimum over all frames (speech included).
    const db = Math.max(-100, toDb(f.mic));
    this.smoothDb += 0.2 * (db - this.smoothDb);
    this.minWindow.push(this.smoothDb);
    const maxMin = Math.round(this.opts.minStatSec * 100);
    if (this.minWindow.length > maxMin) this.minWindow.splice(0, this.minWindow.length - maxMin);
    this.allWindow.push(db);
    const maxAll = Math.round(this.opts.backgroundSec * 100);
    if (this.allWindow.length > maxAll) this.allWindow.splice(0, this.allWindow.length - maxAll);
    this.allCache.n = -1;
    if (f.micHi !== undefined && !this.inSpeech) {
      this.hiWindow.push(Math.max(-100, toDb(f.micHi)));
      if (this.hiWindow.length > maxAll) this.hiWindow.splice(0, this.hiWindow.length - maxAll);
      this.hiCache.n = -1;
    }
    if (this.energy.length > 600) this.energy.splice(0, this.energy.length - 600); // 6 s
    if (!this.inSpeech) {
      // Real microphones never read digital silence; clamp so it cannot drag the median.
      this.background.push(Math.max(-100, toDb(f.mic)));
      const max = Math.round(this.opts.backgroundSec * 100);
      if (this.background.length > max) this.background.splice(0, this.background.length - max);
      this.bgCache.at = -1;
    }
  }

  /**
   * Loudest 10 ms energy inside a VAD frame, dB. An energy frame is inside when
   * at least half a millisecond of it is: the two kinds of frame share a clock
   * and their edges meet exactly every 160 ms, where a frame that only touches
   * the VAD frame would otherwise be in or out on floating-point noise.
   */
  private frameDb(t: number): number {
    let best = -200;
    for (let i = this.energy.length - 1; i >= 0; i--) {
      const f = this.energy[i];
      if (f.t + ENERGY_FRAME_SEC - MIN_OVERLAP_SEC <= t) break;
      if (f.t + MIN_OVERLAP_SEC < t + VAD_FRAME_SEC) best = Math.max(best, toDb(f.mic));
    }
    return best;
  }

  pushVad(t: number, p: number): DetectorEvent[] {
    const o = this.opts;
    const out: DetectorEvent[] = [];
    this.vad.push({ t, p });
    if (this.vad.length > 200) this.vad.shift();
    const frameEnd = t + VAD_FRAME_SEC;
    const level = this.frameDb(t);
    const foreground = level > this.foregroundDb();
    const stillForeground = level > this.foregroundDb() - o.continueHysteresisDb;

    if (!this.inSpeech) {
      this.run = p >= o.positiveThreshold && foreground ? this.run + 1 : 0;
      this.fgRun = foreground ? this.fgRun + 1 : 0;
      let confirmedFrames = 0;
      if (this.run >= o.minSpeechFrames) confirmedFrames = this.run;
      else if (this.fgRun >= o.averageFrames) {
        const recent = this.vad.slice(-o.averageFrames);
        const avg = recent.reduce((a, v) => a + v.p, 0) / recent.length;
        if (avg >= o.averageThreshold) confirmedFrames = o.averageFrames;
      }
      if (confirmedFrames > 0) {
        this.inSpeech = true;
        const firstRunFrame = this.vad[this.vad.length - confirmedFrames].t;
        const at = this.findOnset(firstRunFrame);
        this.speechStart = at;
        this.lastSpeechFrameEnd = frameEnd;
        out.push({ type: "speech_start", at, confirmedAt: frameEnd });
      }
    } else {
      if (p >= o.negativeThreshold && stillForeground) this.lastSpeechFrameEnd = frameEnd;
      else if (frameEnd - this.lastSpeechFrameEnd >= o.redemptionSec) {
        this.inSpeech = false;
        this.run = 0;
        this.fgRun = 0;
        const at = this.refineEnd(this.lastSpeechFrameEnd);
        this.lastSpeechEnd = at;
        out.push({ type: "speech_end", at, startedAt: this.speechStart });
      }
    }
    return out;
  }

  isSpeaking(): boolean {
    return this.inSpeech;
  }

  private maxProb(a: number, b: number): number {
    let m = 0;
    for (const v of this.vad) if (v.t + VAD_FRAME_SEC > a && v.t < b) m = Math.max(m, v.p);
    return m;
  }

  /** High-band background level (median of recent non-speech audio), dB. */
  private hiBackgroundDb(): number {
    if (this.hiCache.n < 0) {
      const n = this.hiWindow.length;
      if (n < 50) return 0; // unknown: never trust the high band before it is learned
      const s = [...this.hiWindow].sort((a, b) => a - b);
      this.hiCache = { n, value: s[Math.floor(n / 2)] };
    }
    return this.hiCache.value;
  }

  private findOnset(firstRunFrame: number): number {
    const o = this.opts;
    const fg = this.foregroundDb();
    const walkDb = this.onsetThresholdDb();
    const hiThr = Math.max(o.absoluteFloorDb, this.hiBackgroundDb() + o.hiBandMarginDb);
    // A frame is still part of the voice if either the whole band or the
    // fricative band stands above its background.
    const above = (f: EnergyFrame) => toDb(f.mic) > walkDb || (f.micHi !== undefined && toDb(f.micHi) > hiThr);
    const floor = Math.max(this.lastSpeechEnd + 0.05, firstRunFrame - o.maxLookBackSec);
    const frames = this.energy.filter((f) => f.t >= floor && f.t <= firstRunFrame + 0.25);
    if (!frames.length) return firstRunFrame;

    // 1. The first foreground frame at or just before the confirmed run.
    let k = frames.findIndex((f) => f.t >= firstRunFrame - 0.1 && toDb(f.mic) > fg);
    if (k < 0) k = frames.findIndex((f) => f.t >= firstRunFrame - 0.1 && above(f));
    if (k < 0) return firstRunFrame;

    // 2. Walk back while still above the background (bridging a single dipped frame).
    const walkBack = (i: number) => {
      for (;;) {
        if (i > 0 && above(frames[i - 1])) i--;
        else if (i > 1 && above(frames[i - 2])) i -= 2;
        else return i;
      }
    };
    k = walkBack(k);

    // 3. Pull in soft starts: an earlier voiced burst separated by a short gap.
    for (;;) {
      const onset = frames[k].t;
      let j = k - 1;
      while (j >= 0 && !above(frames[j]) && onset - frames[j].t <= o.mergeGapSec) j--;
      if (j < 0 || onset - frames[j].t > o.mergeGapSec) break;
      const endJ = j;
      const startJ = walkBack(j);
      const burst = frames.slice(startJ, endJ + 1);
      // How long the burst stood out, on the margin that continuing speech needs: its rising and
      // falling edges are part of it. A first syllable of 100 ms in noise is confirmed by itself
      // only when three VAD frames happen to fall on its loudest 60–70 ms; when they don't, it has
      // to be recognised here, and its edges were being left out of its length. The peak below still
      // has to clear the full margin, which talk in the background doesn't.
      const fgSec = burst.filter((f) => toDb(f.mic) > fg - o.continueHysteresisDb).length * ENERGY_FRAME_SEC;
      const peak = Math.max(...burst.map((f) => toDb(f.mic)));
      const p = this.maxProb(frames[startJ].t, frames[endJ].t + ENERGY_FRAME_SEC);
      if (fgSec < o.minBurstSec || p < o.burstMinProb || peak < this.backgroundDb() + o.burstPeakMarginDb) break;
      k = startJ;
    }
    return frames[k].t;
  }

  private refineEnd(sileroEnd: number): number {
    const thr = this.onsetThresholdDb();
    const frames = this.energy.filter((f) => f.t >= sileroEnd - 0.3 && f.t <= sileroEnd + 0.1);
    for (let k = frames.length - 1; k >= 0; k--) if (toDb(frames[k].mic) > thr) return frames[k].t + ENERGY_FRAME_SEC;
    return sileroEnd;
  }
}
