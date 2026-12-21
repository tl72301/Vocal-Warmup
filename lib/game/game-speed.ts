import type { Mode } from "@/lib/conductor/plan";
import { levelOf, pickQuestion, type BankQuestion, type QuestionBank } from "@/lib/plan/types";
import { BACKCHANNEL_MAX_SEC } from "@/lib/scoring/backchannel";
import type { Thresholds } from "@/lib/scoring/score";

/**
 * Game speed, run by code. Pure and deterministic:
 * it reads time only from what it is given and returns steps for the app to
 * carry out (the voice asks, queues, nudges or offers to stop).
 *
 * - Difficulty runs 1–5 and starts at 2. Two fast answers in a row raise it;
 *   one very slow answer (≥ T_slow) or a 5-second freeze lowers it.
 * - "Fast" is an answer whose start would score at least 60 on the Speed scale
 *   (2.2 s with the default thresholds); "very slow" is T_slow or more. Both
 *   follow the user's own thresholds once their baseline exists.
 * - The next prompt is handed to the voice silently while the user answers, so
 *   it is ready the moment they finish (no thinking delay). Every second main
 *   question is followed by its pre-planned follow-up ("why?", "a number?").
 * - A general warm-up's sets follow up sooner and more freely: the first thing
 *   they say (their first line, or the first question) gets one follow-up, which
 *   the voice makes from their own words (the planned one is the fallback). If
 *   that brought out a clear detail and there is room before the round's end,
 *   the voice may invite one short second take. Once per round, never as a
 *   correction, and skipped rather than crowding the finish.
 * - An answer that runs past its window (shorter at higher levels) gets a
 *   gentle move-on at the next pause; if they're still going a few seconds
 *   later, the voice cuts in politely. No move-on starts in the round's last
 *   stretch: there's no time left for another question, so the round ends on
 *   their answer.
 * - The opening is theirs. It is never cut into: only an opening running well
 *   past its window gets a move-on, at a clear pause. If the voice takes a turn
 *   before the opening has had a fair run (in a pause mid-opening, say), what
 *   they say next is likely the rest of it, so it keeps the same protection.
 *   A pause mid-opening doesn't end it either: on resume they carry on.
 * - Early end: with a baseline, two answers in a row at the user's sharp level
 *   (their own fastest typical start) after 70% of the session → offer to stop.
 * - Build up, then land: it should leave you confident.
 *   Every hard question (level 4+) is followed by an easier one. From two
 *   thirds of the round on, the level never rises and drops to ground the user
 *   already handled quickly (at most level 3), with no follow-ups, so the round
 *   ends on questions they can nail.
 *
 * Rule 2: the level is a code-side number. Nothing here is ever spoken.
 */

export const START_LEVEL = 2;
export const MIN_LEVEL = 1;
export const MAX_LEVEL = 5;
export const FREEZE_SEC = 5;
/** An answer start is "fast" when it would score at least this on the Speed scale (0–1). */
export const FAST_SPEED = 0.6;
export const EARLY_END_PROGRESS = 0.7;
/** From this fraction of the round on, Game speed lands: no harder questions, back to familiar ground. */
export const LAND_FROM = 2 / 3;
/** A question at this level or above is hard: an easier one always follows it. */
export const HARD_LEVEL = 4;
/** The landing never asks above this level. */
export const LAND_MAX_LEVEL = 3;
/** A user who spoke this recently is still "in" their answer (for the move-on window). */
const STILL_ANSWERING_SEC = 1.5;
/**
 * An answer that begins over the voice's last word has no measured start, so
 * the session never reports it. After this much speech since the voice's turn
 * it is taken as the answer all the same: the next question is handed over and
 * the answer gets its own window. (Its timing is unknown: the level stays.)
 */
export const UNTIMED_ANSWER_SEC = 2;
/**
 * They spoke last and nobody has said anything for this long: the voice is
 * told to ask a question now. In a real session the voice sat silent for seven
 * seconds after an answer that had collided with its cut-in.
 */
export const STALL_SEC = 4;
/** Less than this said since the voice's last sound ("um", a cough) is not something to pick up on. */
const STALL_SPOKE_SEC = 1;
/** The end of a sound is confirmed a moment late, so a turn watched live looks this much longer. */
const SEEN_LATE_SEC = 0.4;

/**
 * How long an answer may run at each level before the voice moves on at the
 * next pause. Game speed is for short, sharp answers: these were 45–80 s
 * (Interview) and 35–60 s (Presentation) until a real session where a long
 * answer was never moved on.
 */
export const ANSWER_WINDOW_SEC: Record<Mode, readonly number[]> = {
  interview: [50, 45, 40, 35, 30],
  exam: [30, 25, 22, 20, 18],
  presentation: [35, 30, 25, 22, 20],
  quick: [35, 30, 25, 22, 20],
};
/** Still talking this long after the move-on at the next pause: the voice cuts in politely. */
export const CUT_IN_AFTER_SEC = 8;
/**
 * With less than this left in the round, no move-on (so no cut-in after it either):
 * another question wouldn't fit before the round winds down. A cut-in 18 s before the
 * end asked a question the voice was told, seconds later, not to follow up, and the
 * round ended in silence. A cut-in after an earlier move-on comes at least 22 s before.
 */
export const LAST_QUESTION_SEC = 30;
/** An opening is left alone until this long past the top of its window; then a move-on at a clear pause, never a cut-in. */
export const OPENER_GRACE_SEC = 30;
/**
 * A fair run for an opening without a target length. If the voice takes a turn sooner (or, with a
 * target, before its lower bound), the opening may have been cut short, so the next answer is
 * treated as the rest of it.
 */
export const OPENER_MIN_SEC = 20;

/**
 * A second take is offered only with at least this much of the round left when it is handed
 * over: room for the take, one more question after it and the round's wind-down.
 */
export const SECOND_TAKE_MIN_LEFT_SEC = 50;

/** `second_take`: the voice may invite one more go at the first thing they said; `text` is the question it asks otherwise. */
export type PromptKind = "opener" | "question" | "follow_up" | "second_take";

export interface Prompt {
  kind: PromptKind;
  text: string;
  level: number;
  /** A follow-up the voice makes from what they just said; `text` is only its fallback. */
  free?: boolean;
  /** For a second take: what it would be of, as the voice is told. */
  takeOf?: string;
}

/** What the screen can say about a prompt: its text, unless the voice chooses the words. */
export function shownPrompt(p: Prompt): string {
  return p.free || p.kind === "second_take" ? "Your partner picks up on what you just said." : p.text;
}

export type GameStep =
  /** Say this now (round start or after a resume). `carryOn`: they paused mid-opening; invite them to go on with it. */
  | { type: "ask"; prompt: Prompt; resumed: boolean; carryOn?: boolean }
  /** Silent context: ask this once they finish the current answer. `replace`: instead of the one handed over before. */
  | { type: "queue"; prompt: Prompt; replace?: boolean }
  /** They froze: a gentle nudge, with an easier prompt to offer. */
  | { type: "nudge"; prompt: Prompt | null }
  /** They spoke last and it has gone quiet: respond to them and ask this now. */
  | { type: "pick_up"; prompt: Prompt }
  /** The answer ran past its window: move on at the next natural pause, or (`cutIn`) cut in politely now. */
  | { type: "move_on"; cutIn: boolean }
  | { type: "offer_end" }
  | { type: "level"; from: number; to: number; why: "fast" | "slow" | "freeze" | "land" };

export interface GameOptions {
  mode: Mode;
  bank: QuestionBank;
  thresholds: Thresholds;
  /** The user's sharp start time (personal T_fast) once a baseline exists, else null. */
  sharpSec: number | null;
  /** The opener's window in seconds ([min, max]), or null when the opener isn't timed. */
  openerWindow: [number, number] | null;
}

export interface GameTick {
  now: number;
  userSpeaking: boolean;
  aiSpeaking: boolean;
  /** When the AI voice last stopped (session seconds), or null. */
  aiLastEnd: number | null;
  /** When the AI voice's last sound began, if known (its exact length tells a turn from an "mm-hm"). */
  aiLastStart?: number | null;
  /** Fraction of the whole session elapsed, 0–1. */
  progress: number;
  /** Fraction of this Game speed round elapsed, 0–1 (for the landing). */
  roundProgress?: number;
  /** Seconds left until this Game speed round's planned end (no move-on in its last stretch). */
  roundLeftSec?: number;
}

export function fastSec(t: Thresholds): number {
  return t.tSlow - FAST_SPEED * (t.tSlow - t.tFast);
}

export class GameSpeed {
  level = START_LEVEL;
  /** Prompts handed to the voice, in order. */
  readonly asked: Prompt[] = [];
  private used = new Set<string>();
  private startedAt: number | null = null;
  private fastStreak = 0;
  private sharpStreak = 0;
  private offered = false;
  private mainAnswered = 0;
  /** The prompt the user is answering now (the last one asked or queued and then asked). */
  private current: { prompt: Prompt; question: BankQuestion | null } | null = null;
  private queued: { prompt: Prompt; question: BankQuestion | null } | null = null;
  private answerStart: number | null = null;
  /** When the move-on at the next pause was handed over for this answer, or null. */
  private movedOnAt: number | null = null;
  /** The voice has been told to cut in on this answer. */
  private cutIn = false;
  /** The voice took a turn before the opening had a fair run: when the opening began, so this answer still counts as it. */
  private openingFrom: number | null = null;
  private lastUserSpeech = -Infinity;
  private nudgedFor: number | null = null;
  /** The last third of the round: no harder questions, familiar ground. */
  private landing = false;
  /** The highest level the user has answered quickly: ground they've handled well. */
  private comfort = 0;
  /** A freeze only counts for a voice turn that ended after this (round start, or the last resume). */
  private freezeAfter = -Infinity;
  /** The round's opening prompt, if it has one. */
  private opener: Prompt | null = null;
  /** The last tick (ticks stop while the session is paused) and the voice's last sound. */
  private lastTickAt: number | null = null;
  private lastAiSpeech = -Infinity;
  /** Resumed mid-opening: when, and when the user first spoke again after it. */
  private carryOnFrom: number | null = null;
  private spokeAfterResume: number | null = null;
  /** The voice's sound still going (since when), and the start of its last real turn (not an "mm-hm"). */
  private voiceRunFrom: number | null = null;
  private voiceTurnFrom: number | null = null;
  /** When the user first spoke since the voice's last sound, or null. */
  private spokeFrom: number | null = null;
  /** When the question now waiting was handed to the voice. */
  private queuedAt = -Infinity;
  /** The round's first follow-up (to the first thing they said): a second take can only follow this one. */
  private firstFollowUp: Prompt | null = null;
  /** Seconds left in the round at the last tick, if the app said. */
  private roundLeft: number | null = null;

  constructor(readonly opts: GameOptions) {}

  get offeredEnd(): boolean {
    return this.offered;
  }

  /** The user is giving their opening, or carrying it on after the voice spoke too soon (for the voice's wording). */
  get answeringOpener(): boolean {
    return this.current?.prompt.kind === "opener" || this.openingFrom !== null;
  }

  /** Round start: the first prompt is the opener (Interview, Presentation) or a first question. */
  start(now: number): GameStep[] {
    this.startedAt = now;
    const opener = this.opts.bank.opener.trim();
    const first: { prompt: Prompt; question: BankQuestion | null } = opener
      ? { prompt: { kind: "opener", text: opener, level: this.level }, question: null }
      : this.next(false);
    if (first.prompt.kind === "opener") this.opener = first.prompt;
    return [this.ask(first, false)];
  }

  /**
   * After a pause or a dropped voice: a fresh prompt at the current level. Paused
   * during the opening (the voice hasn't spoken since it had a fair run), they carry
   * on with it instead, still protected and timed without the pause; before they
   * began it, it's asked again.
   */
  resume(now: number): GameStep[] {
    this.startedAt ??= now;
    // What the voice said before the pause is old news: no freeze until it has spoken again.
    this.freezeAfter = now;
    this.movedOnAt = null;
    this.cutIn = false;
    this.voiceRunFrom = null;
    this.voiceTurnFrom = null;
    this.spokeFrom = null;
    const openedAt = this.openingFrom ?? (this.current?.prompt.kind === "opener" ? this.answerStart : null);
    const fairRun = this.opts.openerWindow?.[0] ?? OPENER_MIN_SEC;
    if (this.opener && openedAt !== null && this.lastAiSpeech < openedAt + fairRun) {
      // The opening so far, without the pause (ticks stop while paused).
      this.openingFrom = now - Math.max(0, (this.lastTickAt ?? now) - openedAt);
      this.answerStart = now;
      this.carryOnFrom = now;
      this.spokeAfterResume = null;
      const out: GameStep[] = [{ type: "ask", prompt: this.opener, resumed: true, carryOn: true }];
      // A new voice needs the next question again.
      if (this.queued) {
        this.queuedAt = now;
        out.push({ type: "queue", prompt: this.queued.prompt });
      }
      return out;
    }
    this.answerStart = null;
    this.openingFrom = null;
    this.carryOnFrom = null;
    this.queued = null;
    // They hadn't begun it: ask for it again.
    if (this.opener && this.current?.prompt.kind === "opener" && openedAt === null) return [this.ask({ prompt: this.opener, question: null }, true)];
    return [this.ask(this.next(false), true)];
  }

  /**
   * The user started answering after the voice stopped, `seconds` after it stopped.
   * `voiceFrom`: when that voice turn began, if known (else its end is used).
   */
  onResponse(seconds: number, now: number, voiceFrom?: number): GameStep[] {
    return this.respond(seconds, now, voiceFrom);
  }

  /** An answer has begun at `now`. `seconds` is null when its start couldn't be measured: the level stays as it is. */
  private respond(seconds: number | null, now: number, voiceFrom?: number): GameStep[] {
    if (this.startedAt === null) return [];
    const asked = voiceFrom ?? now - (seconds ?? 0);
    // Back from a pause mid-opening: their first words after the welcome-back are the rest of the opening.
    if (this.carryOnFrom !== null) {
      const resumedBefore = this.spokeAfterResume !== null && this.spokeAfterResume < asked - 0.3;
      this.carryOnFrom = null;
      if (!resumedBefore) {
        this.answerStart = now;
        this.movedOnAt = null;
        this.cutIn = false;
        this.nudgedFor = null;
        return [];
      }
    }
    const out: GameStep[] = [];
    // Did the voice speak before their opening had a fair run? Then this is probably the rest of it.
    const opening = this.openingFrom ?? (this.current?.prompt.kind === "opener" ? this.answerStart : null);
    const fairRun = this.opts.openerWindow?.[0] ?? OPENER_MIN_SEC;
    this.openingFrom = opening !== null && asked - opening < fairRun ? opening : null;
    // The queued prompt has now been asked; it is what they are answering.
    if (this.queued) {
      this.current = this.queued;
      this.queued = null;
    }
    this.answerStart = now;
    this.movedOnAt = null;
    this.cutIn = false;
    this.nudgedFor = null;
    const t = this.opts.thresholds;
    const answering = this.current?.prompt;
    const isQuestion = answering?.kind === "question" || answering?.kind === "follow_up" || answering?.kind === "second_take";
    if (isQuestion && seconds !== null && seconds <= fastSec(t)) this.comfort = Math.max(this.comfort, answering!.level);
    if (seconds === null) {
      // Not known to be fast or slow: it earns nothing and costs nothing.
      this.fastStreak = 0;
    } else if (seconds >= t.tSlow) {
      this.fastStreak = 0;
      this.shift(-1, "slow", out);
    } else if (seconds <= fastSec(t)) {
      this.fastStreak++;
      if (this.fastStreak >= 2) {
        this.fastStreak = 0;
        this.shift(1, "fast", out);
      }
    } else {
      this.fastStreak = 0;
    }
    const sharp = this.opts.sharpSec;
    this.sharpStreak = sharp !== null && seconds !== null && seconds <= sharp ? this.sharpStreak + 1 : 0;
    if (this.current?.prompt.kind === "question" || this.current?.prompt.kind === "second_take") this.mainAnswered++;
    // Ready the next prompt now, so there is no thinking delay when they finish.
    // After a hard question comes an easier one (no follow-up digging deeper); the landing has no follow-ups.
    const hard = isQuestion && answering!.level >= HARD_LEVEL;
    const bank = this.opts.bank;
    const free = !!bank.freeFollowUps;
    // The first thing they say gets a follow-up in a general set: their first line, or (with none) the first question.
    const afterOpener = free && this.current?.prompt.kind === "opener" && this.firstFollowUp === null && !this.landing ? bank.openerFollowUp : undefined;
    const turn = free && !this.opener ? 1 : 0;
    const followUp =
      afterOpener ??
      (!hard && !this.landing && this.current?.prompt.kind === "question" && this.mainAnswered % 2 === turn && (seconds ?? 0) < t.tSlow
        ? this.current.question?.followUps.find((f) => !this.used.has(f))
        : undefined);
    if (followUp) this.used.add(followUp);
    // One second take, after that first follow-up, when the round has room for it and for a question after.
    const take =
      !followUp && !!bank.takeOf && this.firstFollowUp !== null && this.current?.prompt === this.firstFollowUp && !this.landing && (this.roundLeft ?? 0) >= SECOND_TAKE_MIN_LEFT_SEC;
    const next: { prompt: Prompt; question: BankQuestion | null } = followUp
      ? { prompt: { kind: "follow_up", text: followUp, level: this.level, ...(free ? { free: true } : {}) }, question: null }
      : this.next(false, hard ? Math.min(this.level, answering!.level - 1) : this.level);
    // Only the follow-up to the very first thing they said can lead to a second take.
    if (followUp && free && this.firstFollowUp === null && (afterOpener !== undefined || this.mainAnswered === 1)) this.firstFollowUp = next.prompt;
    // The question picked is what the voice asks if no clear detail came up.
    if (take) next.prompt = { ...next.prompt, kind: "second_take", takeOf: bank.takeOf };
    this.queued = next;
    this.queuedAt = now;
    this.asked.push(next.prompt);
    out.push({ type: "queue", prompt: next.prompt });
    return out;
  }

  /** The voice has had a real turn since the last answer began: that answer is over. */
  private get voiceTookTurn(): boolean {
    return this.voiceTurnFrom !== null && (this.answerStart === null || this.voiceTurnFrom > this.answerStart);
  }

  /** Their opening may still be going: it has begun, and the voice hasn't had a turn since it had a fair run. */
  private get openingOpen(): boolean {
    if (!this.answeringOpener) return false;
    const opening = this.openingFrom ?? this.answerStart;
    if (opening === null) return false;
    const fairRun = this.opts.openerWindow?.[0] ?? OPENER_MIN_SEC;
    return this.voiceTurnFrom === null || this.voiceTurnFrom - opening < fairRun;
  }

  tick(i: GameTick): GameStep[] {
    if (this.startedAt === null) return [];
    const out: GameStep[] = [];
    this.lastTickAt = i.now;
    this.roundLeft = i.roundLeftSec ?? null;
    if (i.userSpeaking) this.lastUserSpeech = i.now;
    if (i.aiSpeaking) this.lastAiSpeech = i.now;
    // The voice's turns (a sound as long as a turn, by its exact length once it ends), and what the user has said since.
    if (i.aiSpeaking) {
      this.voiceRunFrom ??= i.aiLastStart ?? i.now;
      if (i.now - this.voiceRunFrom >= BACKCHANNEL_MAX_SEC + SEEN_LATE_SEC) this.voiceTurnFrom = this.voiceRunFrom;
      this.spokeFrom = null;
    } else {
      if (this.voiceRunFrom !== null && i.aiLastEnd !== null && i.aiLastEnd - this.voiceRunFrom >= BACKCHANNEL_MAX_SEC) this.voiceTurnFrom = this.voiceRunFrom;
      this.voiceRunFrom = null;
      if (i.userSpeaking) this.spokeFrom ??= i.now;
    }
    // An answer whose start was never measured (it began over the voice's last word): once they've clearly
    // taken the turn it is their answer, so the next question is handed over as usual.
    if (i.userSpeaking && this.spokeFrom !== null && i.now - this.spokeFrom >= UNTIMED_ANSWER_SEC && this.voiceTookTurn)
      out.push(...this.respond(null, this.spokeFrom, this.voiceTurnFrom ?? undefined));
    // They picked their opening up again before the voice said anything.
    if (this.carryOnFrom !== null && this.spokeAfterResume === null && i.userSpeaking) this.spokeAfterResume = i.now;
    // The landing: from two thirds of the round, back to ground they've handled well.
    if (!this.landing && (i.roundProgress ?? 0) >= LAND_FROM) {
      this.landing = true;
      const target = Math.min(this.level, this.comfort > 0 ? Math.min(this.comfort, LAND_MAX_LEVEL) : START_LEVEL);
      if (target !== this.level) out.push({ type: "level", from: this.level, to: target, why: "land" });
      this.level = target;
      // A harder question already handed to the voice is swapped for one on easy ground.
      if (this.queued && this.queued.prompt.kind !== "opener" && this.queued.prompt.level > LAND_MAX_LEVEL) {
        const easier = this.next(true, target);
        if (easier.prompt.level <= LAND_MAX_LEVEL) {
          this.queued = easier;
          this.queuedAt = i.now;
          this.asked.push(easier.prompt);
          out.push({ type: "queue", prompt: easier.prompt, replace: true });
        }
      }
    }
    // A freeze: the voice stopped, and five seconds on the user hasn't started.
    const aiEnd = i.aiLastEnd;
    if (
      aiEnd !== null &&
      aiEnd >= this.startedAt &&
      aiEnd >= this.freezeAfter &&
      !i.userSpeaking &&
      !i.aiSpeaking &&
      this.lastUserSpeech < aiEnd &&
      i.now - aiEnd >= FREEZE_SEC &&
      this.nudgedFor === null
    ) {
      this.nudgedFor = aiEnd;
      this.fastStreak = 0;
      this.sharpStreak = 0;
      this.shift(-1, "freeze", out);
      const easier = this.next(true);
      // The easier prompt replaces whatever was waiting.
      this.queued = easier;
      this.queuedAt = i.now;
      this.asked.push(easier.prompt);
      out.push({ type: "nudge", prompt: easier.prompt });
    }
    // Dead air: they spoke last and it has stayed quiet. Whatever the reason, the voice is given a question
    // to ask now: the one it holds if it hasn't had a turn to ask it, else a new one. Never in their opening.
    if (
      !i.userSpeaking &&
      !i.aiSpeaking &&
      this.spokeFrom !== null &&
      this.lastUserSpeech - this.spokeFrom >= STALL_SPOKE_SEC &&
      i.now - this.lastUserSpeech >= STALL_SEC &&
      !this.openingOpen
    ) {
      const waiting = this.queued && this.voiceTurnFrom !== null && this.voiceTurnFrom > this.queuedAt ? null : this.queued;
      const pick = waiting ?? this.next(false);
      if (!waiting) {
        // What it held has been asked: that is what they were answering.
        if (this.queued) this.current = this.queued;
        this.asked.push(pick.prompt);
      }
      this.queued = pick;
      this.queuedAt = i.now;
      // The voice owes a turn now: nothing it said before counts as asking this.
      this.voiceTurnFrom = null;
      this.spokeFrom = null;
      this.answerStart = null;
      this.movedOnAt = null;
      this.cutIn = false;
      this.nudgedFor = null;
      out.push({ type: "pick_up", prompt: pick.prompt });
    }
    // An answer that runs long: move on at the next natural pause, then cut in if they're still going.
    // No move-on starts in the round's last stretch: no other question would fit, so the round ends on this answer.
    const late = (i.roundLeftSec ?? Infinity) < LAST_QUESTION_SEC;
    // Once the voice has had a turn, that answer is over: what they say next is timed as a new one.
    if (this.answerStart !== null && !this.cutIn && !this.voiceTookTurn && i.now - this.lastUserSpeech < STILL_ANSWERING_SEC) {
      const opener = this.answeringOpener;
      // Timed by the level of the question they're answering, not the one their quick start just earned.
      const level = this.current?.prompt.level ?? this.level;
      const window = opener ? (this.opts.openerWindow?.[1] ?? ANSWER_WINDOW_SEC[this.opts.mode][level - 1] + 30) : ANSWER_WINDOW_SEC[this.opts.mode][level - 1];
      // An opening carried on after the voice spoke too soon is timed from where it began.
      const elapsed = i.now - (this.openingFrom ?? this.answerStart);
      if (opener) {
        // Never cut into their opening; only one far past its window gets a move-on, at a clear pause.
        if (this.movedOnAt === null && !late && elapsed >= window + OPENER_GRACE_SEC) {
          this.movedOnAt = i.now;
          out.push({ type: "move_on", cutIn: false });
        }
      } else if (this.movedOnAt === null) {
        if (elapsed >= window && !late) {
          this.movedOnAt = i.now;
          out.push({ type: "move_on", cutIn: false });
        }
      } else if (i.now - this.movedOnAt >= CUT_IN_AFTER_SEC && !i.aiSpeaking) {
        // No pause came (a fluent speaker barely leaves one): step in now, kindly.
        this.cutIn = true;
        // Its turn starts here: an earlier try that was talked over doesn't count as having asked.
        this.voiceTurnFrom = null;
        out.push({ type: "move_on", cutIn: true });
      }
    }
    // Early end: sharp twice in a row, late enough, and a baseline to compare with.
    if (!this.offered && this.opts.sharpSec !== null && this.sharpStreak >= 2 && i.progress >= EARLY_END_PROGRESS) {
      this.offered = true;
      out.push({ type: "offer_end" });
    }
    return out;
  }

  private ask(p: { prompt: Prompt; question: BankQuestion | null }, resumed: boolean): GameStep {
    this.current = p;
    this.queued = null;
    this.asked.push(p.prompt);
    return { type: "ask", prompt: p.prompt, resumed };
  }

  private shift(by: number, why: "fast" | "slow" | "freeze", out: GameStep[]): void {
    // Nothing gets harder once the round is landing.
    if (by > 0 && this.landing) return;
    const to = Math.min(MAX_LEVEL, Math.max(MIN_LEVEL, this.level + by));
    if (to !== this.level) out.push({ type: "level", from: this.level, to, why });
    this.level = to;
  }

  /**
   * The next question at `level` (default: the current level). Easier, or the
   * landing: at or below it. Never a question already asked while new ones are
   * left: out of new easy questions, an
   * unused follow-up of an easy question comes next, then the easiest new
   * question; only when everything has been asked does it reuse the ones asked
   * longest ago.
   */
  private next(easier: boolean, level = this.level): { prompt: Prompt; question: BankQuestion | null } {
    const bank = this.opts.bank;
    const lvl = Math.max(MIN_LEVEL, level);
    const capped = easier || this.landing || lvl < this.level;
    const fresh = bank.questions.filter((x) => !this.used.has(x.text));
    const pick = (qs: BankQuestion[], at: number) => pickQuestion({ ...bank, questions: qs }, at, new Set());
    let q: BankQuestion | null = null;
    if (fresh.length && !capped) q = pick(fresh, lvl);
    else if (fresh.length) {
      // The landing takes anything on easy ground (level 3 or lower) before going harder.
      const ceiling = this.landing ? Math.max(lvl, LAND_MAX_LEVEL) : lvl;
      const easy = fresh.filter((x) => levelOf(x.difficulty) <= lvl);
      const fair = fresh.filter((x) => levelOf(x.difficulty) <= ceiling);
      if (easy.length) q = pick(easy, lvl);
      else if (fair.length) q = pick(fair, lvl);
      else {
        // A new follow-up on easy ground before a harder question.
        const host = bank.questions
          .filter((x) => levelOf(x.difficulty) <= ceiling)
          .sort((a, b) => levelOf(b.difficulty) - levelOf(a.difficulty))
          .find((x) => x.followUps.some((f) => !this.used.has(f)));
        const f = host?.followUps.find((x) => !this.used.has(x));
        if (host && f) {
          this.used.add(f);
          return { prompt: { kind: "question", text: f, level: levelOf(host.difficulty) }, question: null };
        }
        q = pick(fresh, MIN_LEVEL);
      }
    } else {
      // Everything has been asked: the ones asked longest ago, never the last few.
      const recent = new Set(this.asked.slice(-6).map((p) => p.text));
      const old = bank.questions.filter((x) => !recent.has(x.text));
      const pool = old.length ? old : bank.questions;
      const easy = capped ? pool.filter((x) => levelOf(x.difficulty) <= lvl) : [];
      q = pick(easy.length ? easy : pool, lvl);
    }
    if (!q) return { prompt: { kind: "question", text: bank.opener, level: lvl }, question: null };
    this.used.add(q.text);
    return { prompt: { kind: "question", text: q.text, level: levelOf(q.difficulty) }, question: q };
  }
}
