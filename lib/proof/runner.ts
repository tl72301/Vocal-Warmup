import { DIGITS, PROOF_LINES } from "@/content/drills";
import { DIGIT_GAP_SEC, Staircase, answerWindowSec, isReverse, makeDigits, parseDigits } from "./digit-span";

/**
 * Runs one number check: the spoken intro, then strings of digits, each
 * answered backwards, until the staircase ends or the time is up. Everything
 * it needs from the outside world comes in through `io`, so the logic is
 * tested without a browser.
 */

/** Both checks get the same working time, so before and after are a fair pair. */
export const CHECK_BUDGET_SEC = 50;

export type ProofPhase = "intro" | "listen" | "answer" | "scoring" | "done";

export interface ProofState {
  which: "before" | "after";
  phase: ProofPhase;
  /** Trials so far (for a quiet progress hint; never the lengths or results). */
  trial: number;
}

export interface ProofIo {
  /** Play a recorded line and wait for it to end. */
  play(id: string): Promise<void>;
  /** Play recorded digits one per `gapSec`. */
  playSequence(ids: string[], gapSec: number): Promise<void>;
  /** Record the user's answer: ends when they finish, or after `maxSec`. Null if nothing was recorded. */
  record(maxSec: number): Promise<Blob | null>;
  /** The words in a recording. */
  transcribe(clip: Blob): Promise<string>;
  /** Session clock, seconds. */
  now(): number;
}

export interface ProofResult {
  which: "before" | "after";
  /**
   * Longest string said back in reverse; null when it couldn't be measured: no trial
   * could be run, or the transcription failed and cost the check its fair share of time.
   */
  span: number | null;
  /** Trials that were read (right or wrong). */
  trials: { len: number; correct: boolean }[];
  /** Answers that couldn't be read because the transcription failed (not counted as misses). */
  failed: number;
}

/** Stop a check after this many failed transcriptions in a row: the service is down, not the user. */
export const MAX_FAILED_IN_A_ROW = 2;

/** What a trial needs, at a normal answering pace (the recording itself is capped to the time left). */
const needSec = (len: number) => len * DIGIT_GAP_SEC + 1 + (1.5 + len * 0.9) + 1.5;

export class ProofRunner {
  private stopped = false;

  constructor(
    private readonly io: ProofIo,
    private readonly o: {
      which: "before" | "after";
      seed: number;
      onState: (s: ProofState) => void;
      onTrial?: (t: { len: number; correct: boolean }) => void;
      onFailed?: (t: { len: number }) => void;
    },
  ) {}

  /** Run until the staircase ends or `deadline` (session clock). At most CHECK_BUDGET_SEC of work. */
  async run(deadline: number): Promise<ProofResult> {
    const rnd = mulberry(this.o.seed);
    const end = Math.min(deadline, this.io.now() + CHECK_BUDGET_SEC);
    const left = () => end - this.io.now();
    const s = new Staircase();
    let failed = 0;
    let failedInARow = 0;
    const state = (phase: ProofPhase) => !this.stopped && this.o.onState({ which: this.o.which, phase, trial: s.trials.length });

    state("intro");
    await this.io.play(this.o.which === "before" ? PROOF_LINES.intro.id : PROOF_LINES.again.id);
    while (!this.stopped && !s.done && left() >= needSec(s.length)) {
      const digits = makeDigits(s.length, rnd);
      state("listen");
      await this.io.playSequence(digits.map((d) => DIGITS[d].id), DIGIT_GAP_SEC);
      if (this.stopped) break;
      await this.io.play(PROOF_LINES.cue.id);
      if (this.stopped) break;
      state("answer");
      const clip = await this.io.record(Math.max(1.5, Math.min(answerWindowSec(digits.length), left() - 1.5)));
      if (this.stopped) break;
      state("scoring");
      // Nothing recorded, or words that aren't the digits backwards, is a miss. A failed
      // transcription is not: nobody knows what was said, so the trial doesn't count and
      // the same length comes again with new digits.
      let said = "";
      let unread = false;
      try {
        if (clip) said = await this.io.transcribe(clip);
      } catch {
        unread = true;
      }
      if (this.stopped) break;
      if (unread) {
        failed++;
        this.o.onFailed?.({ len: digits.length });
        if (++failedInARow >= MAX_FAILED_IN_A_ROW) break;
        continue;
      }
      failedInARow = 0;
      const correct = isReverse(digits, parseDigits(said));
      s.record(correct);
      this.o.onTrial?.({ len: digits.length, correct });
    }
    state("done");
    if (!this.stopped && deadline - this.io.now() > 2.2) await this.io.play(PROOF_LINES.done.id);
    // Both checks get the same working time so they are a fair pair. Time lost to failed
    // transcriptions breaks that unless the staircase still ended on the user's own answers.
    const measured = s.trials.length > 0 && (failed === 0 || s.done);
    return { which: this.o.which, span: measured ? s.span : null, trials: s.trials, failed };
  }

  stop(): void {
    this.stopped = true;
  }
}

function mulberry(seed: number): () => number {
  let a = seed >>> 0 || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
