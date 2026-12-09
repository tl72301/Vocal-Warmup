import { BACKCHANNEL_MAX_SEC } from "@/lib/scoring/backchannel";

/**
 * The opener timer: the length of the opening answer in seconds. The opener runs from the user's first speech after the prompt to
 * the end of their last speech before a long silence or the AI's next turn.
 * Pure: works on speech segments (audio-clock seconds).
 */

export interface Segment {
  start: number;
  end: number;
}

/** A pause this long (or the AI speaking) ends the opener. Openings have thinking pauses: 5 s. */
export const OPENER_GAP_SEC = 5;
/**
 * Anything shorter isn't an opening: it's a question back ("in general, or
 * this role?") or a false start. The timer keeps listening instead of locking
 * on it (a 3.5 s fragment was once scored as the opener).
 */
export const MIN_OPENER_SEC = 8;

export function openerSeconds(segments: Segment[], promptEnd: number, aiNextStart = Infinity, gapSec = OPENER_GAP_SEC): number | null {
  const span = openerSpan(segments, promptEnd, aiNextStart, gapSec);
  return span ? span.end - span.start : null;
}

/** Where the opener started and ended (audio clock), so it can be measured in real time. */
export function openerSpan(segments: Segment[], promptEnd: number, aiNextStart = Infinity, gapSec = OPENER_GAP_SEC): Segment | null {
  const after = segments.filter((s) => s.start >= promptEnd - 0.2 && s.start < aiNextStart).sort((a, b) => a.start - b.start);
  if (!after.length) return null;
  const start = after[0].start;
  let end = Math.min(after[0].end, aiNextStart);
  for (const s of after.slice(1)) {
    if (s.start - end > gapSec) break;
    end = Math.min(Math.max(end, s.end), aiNextStart);
  }
  return { start, end };
}

/** Opener windows by mode (60–90 s for Interview; the user's own target for Presentation). */
export function openerWindow(mode: string, presentationTargetSec?: number): [number, number] | null {
  if (mode === "interview") return [60, 90];
  if (mode === "presentation") {
    const t = presentationTargetSec ?? 60;
    return [Math.round(t * 0.85), Math.round(t * 1.15)];
  }
  return null;
}

/**
 * Times the opener live from detector events (audio-clock seconds): it starts
 * when the prompt's audio ends and finishes when the AI takes a real turn
 * (a segment of at least `aiTurnSec`; backchannels like "mm-hm" don't count)
 * or the round ends. Uses `openerSeconds` for the measurement itself.
 *
 * - Speech that starts over the prompt's tail counts from the prompt's end.
 * - If the voice speaks again before the user has begun (a nudge or a
 *   rephrase), that turn becomes the prompt.
 */
export class OpenerTimer {
  private promptEnd: number | null = null;
  private segs: Segment[] = [];
  private speechStart: number | null = null;
  private aiStart: number | null = null;
  private done = false;
  /** The last measured opener's start and end (audio clock). */
  span: Segment | null = null;
  armed = false;
  /** Back from a pause mid-opening: the voice's welcome-back, if it comes before they go on, isn't the end of it. */
  private welcomeBack = false;
  /** ...and what they say next joins on to what they said before, without the pause in between. */
  private rejoin = false;

  constructor(private readonly aiTurnSec = BACKCHANNEL_MAX_SEC) {}

  /** The opener prompt is on its way: the next AI audio end marks the prompt's end. */
  arm(): void {
    this.armed = true;
    this.promptEnd = null;
    this.segs = [];
    this.done = false;
    this.welcomeBack = false;
    this.rejoin = false;
  }

  /** The session was paused during the opening and resumed: the same opening goes on, and the pause doesn't count. */
  carryOn(): void {
    if (!this.armed || this.done || this.promptEnd === null) return;
    this.welcomeBack = true;
    this.rejoin = true;
  }

  /** Feed one detector event; returns the opener's length once it is known. */
  onEvent(type: string, at: number): number | null {
    if (!this.armed || this.done) return null;
    if (type === "ai_audio_start") {
      this.aiStart = at;
      return null;
    }
    if (type === "ai_audio_end") {
      const start = this.aiStart ?? at;
      if (this.promptEnd === null) {
        this.promptEnd = at;
        this.clipOpen(at);
        return null;
      }
      if (at - start < this.aiTurnSec) return null; // a backchannel
      if (this.welcomeBack) {
        this.welcomeBack = false;
        return null;
      }
      const segs = this.segmentsBefore(start);
      const span = segs.length ? openerSpan(segs, this.promptEnd, start) : null;
      if (span && span.end - span.start >= MIN_OPENER_SEC) {
        this.done = true;
        this.span = span;
        return span.end - span.start;
      }
      // The voice spoke again before they began: that turn is the prompt now.
      this.promptEnd = at;
      this.segs = [];
      this.clipOpen(at);
      return null;
    }
    if (type === "speech_start") {
      if (this.rejoin) this.closeGap(at);
      this.speechStart = at;
      // They picked it up again: the voice's next turn is a real one.
      this.welcomeBack = false;
    }
    if (type === "speech_end" && this.speechStart !== null) {
      if (this.promptEnd !== null && at > this.promptEnd) this.segs.push({ start: Math.max(this.speechStart, this.promptEnd), end: at });
      this.speechStart = null;
    }
    return null;
  }

  /** The round ended (or the session closed): measure what we have. */
  flush(at: number): number | null {
    if (!this.armed || this.done || this.promptEnd === null) return null;
    const segs = [...this.segs];
    if (this.speechStart !== null) segs.push({ start: Math.max(this.speechStart, this.promptEnd), end: at });
    this.speechStart = null;
    if (!segs.length) return null;
    const span = openerSpan(segs, this.promptEnd, Infinity);
    // Too short to be an opening: unmeasured, rather than a wrong number.
    if (!span || span.end - span.start < MIN_OPENER_SEC) return null;
    this.done = true;
    this.span = span;
    return span.end - span.start;
  }

  /** Moves what was said before a pause up to `at`, so the pause and the welcome-back aren't part of the opening. */
  private closeGap(at: number): void {
    this.rejoin = false;
    const last = Math.max(this.promptEnd ?? at, ...this.segs.map((x) => x.end));
    const shift = at - last;
    if (shift <= 0) return;
    this.segs = this.segs.map((x) => ({ start: x.start + shift, end: x.end + shift }));
    this.promptEnd = (this.promptEnd ?? at) + shift;
  }

  /** Speech already under way when the prompt ends counts from the prompt's end. */
  private clipOpen(at: number): void {
    if (this.speechStart !== null && this.speechStart < at) this.speechStart = at;
  }

  /** The user's speech that began before the AI's next turn (an open segment is cut at that turn). */
  private segmentsBefore(aiStart: number): Segment[] {
    const segs = this.segs.filter((x) => x.start < aiStart);
    if (this.speechStart !== null && this.speechStart < aiStart) segs.push({ start: this.speechStart, end: aiStart });
    return segs;
  }
}
