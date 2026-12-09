import { AiSpeechTracker, type DetectorEvent } from "./detectors";

/**
 * Turns detector events into the two core timing measurements:
 *
 * - Response start: the user's speech onset minus the moment the AI's question
 *   audio finished playing on this device. Answers that start while the AI is
 *   still audible are interruptions and are left out.
 * - Time to first sound: the user's speech end to the next AI audio start.
 *
 * Pure: feed it events, read measurements. All times are audio-clock seconds.
 */

export type Measurement =
  | { kind: "response"; onset: number; aiEnd: number; aiStart: number | null; seconds: number }
  | { kind: "interruption"; onset: number }
  /** After the user cut in: how long the AI kept sounding before it stopped. */
  | { kind: "yield"; onset: number; aiEnd: number; seconds: number }
  | { kind: "first_sound"; userEnd: number; aiStart: number; seconds: number }
  /** The user's speech end to the AI's first real words (a segment of at least FIRST_WORDS_MIN_SEC, not a quick "mm"). */
  | { kind: "first_words"; userEnd: number; aiStart: number; seconds: number };

/** An AI turn shorter than this is a backchannel, not a question. */
export const MIN_QUESTION_SEC = 0.6;
/** An AI segment at least this long is words, not an acknowledgment sound. */
export const FIRST_WORDS_MIN_SEC = 0.6;

export class TurnTracker {
  private lastUserEnd = -Infinity;
  private lastMeasuredAiEnd = -Infinity;
  private pendingUserEnd: number | null = null;
  private pendingInterrupt: number | null = null;
  private pendingWords: number | null = null;
  readonly measurements: Measurement[] = [];

  constructor(private readonly ai: AiSpeechTracker) {}

  /** Feed every detector event, in order. Returns new measurements. */
  push(e: DetectorEvent): Measurement[] {
    const out: Measurement[] = [];
    if (e.type === "speech_start") {
      this.pendingUserEnd = null;
      this.pendingWords = null;
      const s = this.ai.stateAt(e.at);
      if (s.overlapping) {
        out.push({ kind: "interruption", onset: e.at });
        this.pendingInterrupt = e.at;
      } else if (s.lastEnd !== null && s.lastEnd > this.lastUserEnd && s.lastEnd > this.lastMeasuredAiEnd) {
        // The AI spoke after the user's previous turn and has now gone quiet. It
        // counts as a question only if the AI's turn held real speech, not just a
        // backchannel ("mm-hm") while the user paused. A turn the user made a short
        // sound over, which the AI talked through, began before that sound: otherwise
        // only its last words would count, and a question could pass for an "mm-hm".
        const turnStart = this.ai.firstSoundingAfter(this.lastUserEnd)?.start ?? s.lastStart ?? s.lastEnd;
        if (s.lastEnd - turnStart >= MIN_QUESTION_SEC) {
          this.lastMeasuredAiEnd = s.lastEnd;
          out.push({ kind: "response", onset: e.at, aiEnd: s.lastEnd, aiStart: turnStart, seconds: e.at - s.lastEnd });
        }
      }
    } else if (e.type === "speech_end") {
      this.lastUserEnd = e.at;
      // The end is only confirmed after a silence window, so the AI may already
      // have started answering: look back as well as forward.
      const seg = this.ai.firstStartAfter(e.at);
      if (seg) out.push({ kind: "first_sound", userEnd: e.at, aiStart: seg.start, seconds: seg.start - e.at });
      else this.pendingUserEnd = e.at;
      const words = this.ai.segments.find((x) => x.start >= e.at && x.end - x.start >= FIRST_WORDS_MIN_SEC);
      if (words) out.push({ kind: "first_words", userEnd: e.at, aiStart: words.start, seconds: words.start - e.at });
      else this.pendingWords = e.at;
    } else if (e.type === "ai_audio_end") {
      if (this.pendingWords !== null && e.startedAt >= this.pendingWords && e.at - e.startedAt >= FIRST_WORDS_MIN_SEC) {
        out.push({ kind: "first_words", userEnd: this.pendingWords, aiStart: e.startedAt, seconds: e.startedAt - this.pendingWords });
        this.pendingWords = null;
      }
      if (this.pendingInterrupt !== null && e.at >= this.pendingInterrupt) {
        out.push({ kind: "yield", onset: this.pendingInterrupt, aiEnd: e.at, seconds: e.at - this.pendingInterrupt });
      }
      this.pendingInterrupt = null;
    } else if (e.type === "ai_audio_start") {
      if (this.pendingUserEnd !== null && e.at >= this.pendingUserEnd) {
        out.push({ kind: "first_sound", userEnd: this.pendingUserEnd, aiStart: e.at, seconds: e.at - this.pendingUserEnd });
      }
      this.pendingUserEnd = null;
    }
    this.measurements.push(...out);
    return out;
  }
}
