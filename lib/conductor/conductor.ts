import { isByCode, isCheck, planSession, type LengthMin, type Mode, type PlannedRound, type RoundId, type SessionPlan } from "./plan";

/**
 * The conductor: the only part that decides what happens next. It starts and
 * ends rounds, tells the voice what each round is, and ends the session on
 * time. It never waits on the model.
 *
 * Deterministic: it reads time only from what it is given (a monotonic clock
 * in seconds, plus wall-clock ms) and returns effects instead of doing things.
 * The app turns effects into voice commands and UI; the simulator turns them
 * into a log it can check.
 *
 * Ending on time:
 * - The closing line is asked for CLOSING_LEAD_SEC before the planned end, so
 *   it finishes about on time.
 * - If the user is mid-sentence then, we wait for them, but only so long that
 *   the line can still finish by the hard deadline (planned end + GRACE_SEC).
 * - If the voice is mid-sentence in Lock in, it gets VOICE_FINISH_SEC to finish.
 * - At the hard deadline we close whatever is happening.
 * - Wall-clock time is checked too: if the device slept and the monotonic clock
 *   fell behind, the wall clock wins, so the session still ends before the event.
 *
 * Live minutes (cost): the voice connects once the mic check hears the user
 * (seconds before the countdown, not for the whole mic check), and is let go while it has nothing to do: during a Speed round long
 * enough to be worth it (it reconnects PRECONNECT_SEC before the next round) and
 * after PAUSE_RELEASE_SEC of a pause. A muted GPT-Live session is still billed
 * as active, so closing it is the only real saving.
 */

export const COUNTDOWN_SEC = 3;
/** Seconds a typical mic check plus countdown takes: the plan Home shows assumes this much. */
export const PREFLIGHT_ALLOWANCE_SEC = 20 + COUNTDOWN_SEC;
export const CLOSING_LEAD_SEC = 7;
export const GRACE_SEC = 10;
/**
 * In Lock in the voice gets this long to finish the sentence it is in before the
 * closing line, so the line doesn't cut into its last words. The line still ends
 * about at the planned end.
 */
export const VOICE_FINISH_SEC = 4;
/** A closing line counts as spoken once audio started after the request and stopped again. */
const CLOSING_MIN_SEC = 2;
/** After a pause or skip, rounds shorter than this are dropped (Lock in never is). */
const MIN_ROUND_SEC = 20;
/**
 * At a round's planned end, wait up to this long for whoever is talking to
 * finish the sentence. The next round starts that much later and is that much
 * shorter; the session's end never moves.
 */
export const SOFT_BOUNDARY_SEC = 4;
/** A round can hand over early (its last exchange done) only this close to its planned end. */
export const EARLY_ADVANCE_MAX_SEC = 15;
/** Reconnect the voice this long before a round that needs it. */
export const PRECONNECT_SEC = 10;
/** Only let the voice go for a gap at least this long (a new session bills 15 s up front). */
export const RELEASE_MIN_SEC = 30;
/** Let the voice go once a pause has lasted this long. */
export const PAUSE_RELEASE_SEC = 20;

export type Phase = "setup" | "preflight" | "countdown" | "round" | "closing" | "done";
/** lockin_done: Lock in's last exchange was done and the closing line came early (still on time). */
export type EndReason = "time" | "user_ended" | "wrapped_up" | "wall_clock" | "too_late" | "lockin_done";

export interface ScheduledRound extends PlannedRound {
  /** Monotonic seconds. */
  start: number;
  end: number;
}

export type Effect =
  | { type: "connect_voice" }
  /** Close the voice for now (it will be connected again when needed). */
  | { type: "release_voice" }
  | { type: "set_voice_input"; muted: boolean }
  | { type: "start_round"; index: number; round: ScheduledRound; first: boolean; resumed?: boolean }
  | { type: "chime"; kind: "start" | "round" | "end" }
  | { type: "duck_ai"; on: boolean }
  /** A pause began or ended. It ends once, whatever ends it: Resume, Skip, Wrap up, or the closing line. */
  | { type: "paused"; on: boolean }
  | { type: "say_closing" }
  | { type: "close"; fade: boolean }
  | { type: "finished"; reason: EndReason; at: number; plannedEnd: number; wallMs: number };

export interface TickInput {
  /** Monotonic seconds (performance.now() / 1000 in the app). */
  mono: number;
  /** Wall clock, epoch ms. */
  wallMs: number;
  userSpeaking: boolean;
  ai: { speaking: boolean; lastStart: number | null; lastEnd: number | null };
}

export interface ConductorOptions {
  mode: Mode;
  lengthMin: LengthMin;
  eventStartsAtMs: number | null;
  /** Run a single round only (an extra speed round after the scorecard). */
  only?: { round: RoundId; sec: number };
  /** Proof mode: a number check before round 1 and after Lock in. */
  proof?: boolean;
  /** A rest session: two number checks with quiet time between. No voice at all. */
  rest?: boolean;
}

export class Conductor {
  phase: Phase = "setup";
  plan: SessionPlan | null = null;
  schedule: ScheduledRound[] = [];
  index = -1;
  /** Planned end and hard deadline, monotonic seconds. */
  endAt = 0;
  deadline = 0;
  closingAt = 0;
  /** The planned end as first scheduled (what "on time" is measured against). */
  originalEndAt = 0;
  private endWallMs = 0;
  private countdownEnd = 0;
  private paused: { at: number } | null = null;
  /** The plan as it looked when the mic check began (decides whether the voice joins there). */
  private preflightPlan: SessionPlan | null = null;
  private closingLineAt: number | null = null;
  private userEnded = false;
  private wrapped = false;
  private lockInDone = false;
  /** Whether the app should have a voice session open right now. */
  voiceOn = false;
  finished: Extract<Effect, { type: "finished" }> | null = null;

  constructor(readonly opts: ConductorOptions) {}

  get done(): boolean {
    return this.phase === "done";
  }

  /**
   * Mic check. The voice isn't connected yet: a mic check can take a while, and live minutes cost.
   * `wallMs` (now) lets the plan decide whether the first round is a spoken one.
   */
  beginPreflight(wallMs?: number): Effect[] {
    if (this.phase !== "setup") return [];
    this.phase = "preflight";
    if (wallMs !== undefined) this.preflightPlan = planSession({ ...this.opts, nowMs: wallMs + COUNTDOWN_SEC * 1000 });
    return [{ type: "set_voice_input", muted: true }];
  }

  /** Whether a plan made now would start with a round the voice speaks in (and isn't already too late). */
  private startsSpoken(plan: SessionPlan): boolean {
    const r = plan.rounds[0];
    return plan.kind !== "too-late" && !!r && !isByCode(r.id);
  }

  /**
   * The spoken round a voice connected now would serve first: the current round if the voice
   * speaks in it, else the next one it does; before the rounds, the plan's first spoken round.
   */
  voiceRound(): RoundId | null {
    const ids = this.index >= 0 ? this.schedule.slice(this.index).map((r) => r.id) : (this.preflightPlan?.rounds ?? this.plan?.rounds ?? []).map((r) => r.id);
    return ids.find((id) => !isByCode(id)) ?? null;
  }

  /** Whether this session uses the live voice at all (an extra speed round runs by code only). */
  get needsVoice(): boolean {
    return this.opts.only?.round !== "speed" && !this.opts.rest;
  }

  /**
   * Whether the voice joins during the mic check. With proof mode the session opens with a
   * check run by code, so the voice joins later, when it's needed, and the mic check doesn't wait for it.
   */
  get voiceAtStart(): boolean {
    if (!this.needsVoice) return false;
    // Proof mode opens with a number check, unless the checks no longer fit before the event: then round one is spoken.
    if (this.preflightPlan) return this.startsSpoken(this.preflightPlan);
    return !this.opts.proof;
  }

  /**
   * The mic check has sat idle with the voice connected (it bills while muted): let it go.
   * "I'm ready" connects it again, if there is still time for a warm-up.
   */
  releaseIdleVoice(): Effect[] {
    if (this.phase !== "preflight" || !this.voiceOn) return [];
    this.voiceOn = false;
    return [{ type: "release_voice" }];
  }

  /**
   * The mic check has heard the user: connect the voice (muted) now, so a
   * connection problem shows before the session starts, and only a few seconds
   * before the countdown are billed.
   */
  heardUser(): Effect[] {
    if (this.phase !== "preflight" || this.voiceOn || !this.voiceAtStart) return [];
    this.voiceOn = true;
    return [{ type: "connect_voice" }];
  }

  /** 3, 2, 1. The voice connects now if the mic check didn't already, and the plan still needs it first. */
  startCountdown(mono: number, wallMs?: number): Effect[] {
    if (this.phase !== "preflight") return [];
    this.phase = "countdown";
    this.countdownEnd = mono + COUNTDOWN_SEC;
    if (this.voiceOn || !this.voiceAtStart) return [];
    // The mic check may have taken a while: is there still a spoken round to start?
    if (wallMs !== undefined && !this.startsSpoken(planSession({ ...this.opts, nowMs: wallMs + COUNTDOWN_SEC * 1000 }))) return [];
    this.voiceOn = true;
    return [{ type: "connect_voice" }];
  }

  /**
   * Effective "now": the monotonic clock, unless the wall clock says more time
   * has passed (the device slept, or a background tab was throttled).
   */
  private effectiveNow(input: TickInput): number {
    if (!this.endWallMs) return input.mono;
    return Math.max(input.mono, this.endAt - (this.endWallMs - input.wallMs) / 1000);
  }

  tick(input: TickInput): Effect[] {
    const out: Effect[] = [];
    if (this.phase === "countdown" && input.mono >= this.countdownEnd) this.beginRounds(input, out);
    if (this.phase === "round") this.tickRounds(input, out);
    if (this.phase === "closing") this.tickClosing(input, out);
    if (this.phase === "round") this.tickVoice(this.effectiveNow(input), out);
    return out;
  }

  /** Before starting a round out of turn (resume, skip, wrap up): connect first, so its instructions queue on the new voice. */
  private ensureVoice(out: Effect[]): void {
    const r = this.schedule[this.index];
    if (this.voiceOn || !this.needsVoice || !r || isByCode(r.id)) return;
    this.voiceOn = true;
    out.push({ type: "connect_voice" });
  }

  /** Connect or let go of the voice as the schedule needs it (rounds only). */
  private tickVoice(now: number, out: Effect[]): void {
    const r = this.schedule[this.index];
    if (!r) return;
    let want: boolean;
    if (this.paused) {
      // Never connect during a pause; let go once it has lasted a while.
      want = this.voiceOn && now - this.paused.at < PAUSE_RELEASE_SEC;
    } else if (isByCode(r.id)) {
      // A round run by code: the voice comes back only for a spoken round right after it.
      const next = this.schedule[this.index + 1];
      const left = r.end - now;
      want = this.needsVoice && !!next && !isByCode(next.id) && left <= (this.voiceOn ? RELEASE_MIN_SEC : PRECONNECT_SEC);
    } else {
      want = this.needsVoice;
    }
    if (want === this.voiceOn) return;
    this.voiceOn = want;
    out.push({ type: want ? "connect_voice" : "release_voice" });
  }

  private beginRounds(input: TickInput, out: Effect[]): void {
    const plan = planSession({ ...this.opts, nowMs: input.wallMs });
    // A rest session has no closing line: it ends when the second check does.
    const lead = this.opts.rest ? 0 : CLOSING_LEAD_SEC;
    this.plan = plan;
    if (plan.kind === "too-late") {
      this.phase = "done";
      this.voiceOn = false;
      const fin = { type: "finished" as const, reason: "too_late" as const, at: input.mono, plannedEnd: input.mono, wallMs: input.wallMs };
      this.finished = fin;
      out.push({ type: "close", fade: false }, fin);
      return;
    }
    let t = input.mono;
    this.schedule = plan.rounds.map((r) => {
      const s = { ...r, start: t, end: t + r.durationSec };
      t = s.end;
      return s;
    });
    this.endAt = this.originalEndAt = t;
    this.endWallMs = plan.endsAtMs;
    this.closingAt = this.endAt - Math.min(lead, plan.totalSec / 3);
    this.deadline = this.endAt + GRACE_SEC;
    this.phase = "round";
    this.index = 0;
    // Round one is spoken but no voice is on its way (proof mode's checks no longer fit, say):
    // connect first, so its opening instructions wait for that voice instead of going nowhere.
    if (this.needsVoice && !this.voiceOn && !isByCode(this.schedule[0].id)) {
      this.voiceOn = true;
      out.push({ type: "connect_voice" });
    }
    out.push({ type: "set_voice_input", muted: false }, { type: "chime", kind: "start" });
    out.push({ type: "start_round", index: 0, round: this.schedule[0], first: true });
  }

  private tickRounds(input: TickInput, out: Effect[]): void {
    const now = this.effectiveNow(input);
    if (now >= this.closingAt) {
      this.enterClosing(now, out);
      return;
    }
    if (this.paused) return;
    const from = this.index;
    while (this.index < this.schedule.length - 1 && now >= this.schedule[this.index].end) {
      const cur = this.schedule[this.index];
      const next = this.schedule[this.index + 1];
      const over = now - cur.end;
      // Don't cut anyone off mid-sentence: hold the change for a few seconds while someone is talking.
      if ((input.userSpeaking || input.ai.speaking) && over < SOFT_BOUNDARY_SEC && next.end - now > MIN_ROUND_SEC) break;
      if (over > 0 && over <= SOFT_BOUNDARY_SEC + 1 && now < next.end) {
        this.schedule[this.index] = { ...cur, end: now, durationSec: now - cur.start };
        this.schedule[this.index + 1] = { ...next, start: now, durationSec: next.end - now };
      }
      this.index++;
    }
    // A device that slept through whole rounds wakes into one: only that one starts, with one chime.
    if (this.index !== from) {
      out.push({ type: "chime", kind: "round" });
      out.push({ type: "start_round", index: this.index, round: this.schedule[this.index], first: false });
    }
  }

  private enterClosing(now: number, out: Effect[]): void {
    this.phase = "closing";
    if (this.paused) {
      this.paused = null;
      out.push({ type: "paused", on: false }, { type: "duck_ai", on: false });
    }
    // Bring the closing forward if we got here early (the user ended).
    this.closingAt = Math.min(this.closingAt, now);
  }

  private tickClosing(input: TickInput, out: Effect[]): void {
    const now = this.effectiveNow(input);
    if (this.opts.rest) {
      const reason: EndReason = this.userEnded ? "user_ended" : input.mono < now - 1 ? "wall_clock" : "time";
      this.phase = "done";
      this.voiceOn = false;
      const fin = { type: "finished" as const, reason, at: now, plannedEnd: this.originalEndAt, wallMs: input.wallMs };
      this.finished = fin;
      out.push({ type: "close", fade: false }, { type: "chime", kind: "end" }, fin);
      return;
    }
    const latestLine = this.deadline - CLOSING_LEAD_SEC;
    if (this.closingLineAt === null) {
      // Let the user finish their sentence, unless that would make us late; and give the voice
      // a moment to finish its own, when it is answering Lock in.
      const voiceFinishing = input.ai.speaking && this.schedule[this.index]?.id === "lockin" && now < this.closingAt + VOICE_FINISH_SEC;
      if (this.userEnded || (!input.userSpeaking && !voiceFinishing) || now >= latestLine) {
        this.closingLineAt = now;
        out.push({ type: "set_voice_input", muted: true }, { type: "say_closing" });
      }
    }
    const at = this.closingLineAt;
    const lineDone =
      at !== null &&
      input.ai.lastStart !== null &&
      input.ai.lastStart >= at + 0.3 &&
      !input.ai.speaking &&
      input.ai.lastEnd !== null &&
      input.ai.lastEnd >= input.ai.lastStart &&
      now - at >= CLOSING_MIN_SEC;
    const lineOverdue = at !== null && now >= at + CLOSING_LEAD_SEC + 1;
    if (lineDone || lineOverdue || now >= this.deadline) {
      const reason: EndReason = this.wrapped ? "wrapped_up" : this.userEnded ? "user_ended" : this.lockInDone ? "lockin_done" : input.mono < now - 1 ? "wall_clock" : "time";
      this.voiceOn = false;
      this.phase = "done";
      const fin = { type: "finished" as const, reason, at: now, plannedEnd: this.originalEndAt, wallMs: input.wallMs };
      this.finished = fin;
      out.push({ type: "close", fade: true }, { type: "chime", kind: "end" }, fin);
    }
  }

  pause(mono: number): Effect[] {
    if (this.phase !== "round" || this.paused) return [];
    this.paused = { at: mono };
    return [{ type: "paused", on: true }, { type: "set_voice_input", muted: true }, { type: "duck_ai", on: true }];
  }

  /** Resume: the end time does not move; the rounds left share the time left. */
  resume(mono: number): Effect[] {
    if (this.phase !== "round" || !this.paused) return [];
    const pausedAt = this.paused.at;
    this.paused = null;
    const was = this.schedule[this.index].id;
    const weights = this.schedule.slice(this.index).map((r, k) => (k === 0 ? Math.max(0, r.end - pausedAt) : r.durationSec));
    this.reflow(mono, weights);
    const out: Effect[] = [{ type: "paused", on: false }, { type: "duck_ai", on: false }, { type: "set_voice_input", muted: false }];
    if (mono < this.closingAt) {
      this.ensureVoice(out);
      const round = this.schedule[this.index];
      // The time left no longer holds the paused round: the next one starts as itself, not as a continuation.
      if (round.id === was) out.push({ type: "start_round", index: this.index, round, first: false, resumed: true });
      else out.push({ type: "chime", kind: "round" }, { type: "start_round", index: this.index, round, first: false });
    }
    return out;
  }

  /**
   * Skip to the next round. The rounds left share the time, except Lock in and
   * the number checks, which keep their planned length: a longer Lock in has
   * nothing to fill it. When nothing else is left to take the time, the session
   * finishes early. Skipping the last round finishes now, with the closing line.
   */
  skip(mono: number): Effect[] {
    if (this.phase !== "round") return [];
    if (this.index >= this.schedule.length - 1) return this.finishNow(mono);
    this.index++;
    this.reflowAfterSkip(mono);
    const out: Effect[] = [];
    if (this.paused) {
      this.paused = null;
      out.push({ type: "paused", on: false }, { type: "duck_ai", on: false }, { type: "set_voice_input", muted: false });
    }
    this.ensureVoice(out);
    out.push({ type: "chime", kind: "round" }, { type: "start_round", index: this.index, round: this.schedule[this.index], first: false });
    return out;
  }

  /**
   * The round's last exchange is done before its planned end (the voice has
   * wrapped up and both are quiet): start the next round now rather than sit in
   * silence. The next round takes the time; the session's end never moves. Only
   * in a round's last seconds, and never into a number check or a rest, whose
   * lengths are fixed.
   */
  advance(mono: number): Effect[] {
    if (this.phase !== "round" || this.paused || this.index >= this.schedule.length - 1) return [];
    const cur = this.schedule[this.index];
    const next = this.schedule[this.index + 1];
    const left = cur.end - mono;
    if (left <= 0 || left > EARLY_ADVANCE_MAX_SEC || isCheck(next.id) || next.id === "rest") return [];
    this.schedule[this.index] = { ...cur, end: mono, durationSec: mono - cur.start };
    this.schedule[this.index + 1] = { ...next, start: mono, durationSec: next.end - mono };
    this.index++;
    return [
      { type: "chime", kind: "round" },
      { type: "start_round", index: this.index, round: this.schedule[this.index], first: false },
    ];
  }

  /**
   * Lock in, the last round, has had its last exchange (the voice reflected back
   * what the user said and both are quiet: lib/session/wind-down.ts). Nothing is
   * left to do, so the closing line comes now instead of after a silence. Not
   * while paused, not when a number check follows, and not when the closing line
   * is due in a moment anyway. Returns whether it closed.
   */
  finishLockIn(mono: number): boolean {
    if (this.phase !== "round" || this.paused || this.index !== this.schedule.length - 1) return false;
    if (this.schedule[this.index].id !== "lockin" || mono >= this.closingAt - 2) return false;
    this.lockInDone = true;
    this.enterClosing(mono, []);
    this.deadline = Math.min(this.deadline, mono + CLOSING_LEAD_SEC + 2);
    return true;
  }

  /**
   * The user took the early-end offer: Lock in starts now and the session ends
   * after it, earlier than planned. Lock in keeps its planned length (or what is
   * left, if less).
   */
  wrapUp(mono: number): Effect[] {
    if (this.phase !== "round") return [];
    const li = this.schedule.findIndex((r) => r.id === "lockin");
    if (li < 0 || this.index >= li) return [];
    const lock = this.schedule[li];
    // Whatever follows Lock in (proof mode's second check) keeps its length.
    const tail = this.schedule.slice(li + 1);
    const tailLen = tail.reduce((a, r) => a + r.durationSec, 0);
    const len = Math.min(lock.durationSec, Math.max(0, this.endAt - mono - tailLen));
    let t = mono + len;
    const after = tail.map((r) => {
      const next = { ...r, start: t, end: t + r.durationSec };
      t = next.end;
      return next;
    });
    const cur = { ...this.schedule[this.index], end: mono, durationSec: mono - this.schedule[this.index].start };
    this.schedule = [...this.schedule.slice(0, this.index), cur, { ...lock, start: mono, end: mono + len, durationSec: len }, ...after];
    this.index = this.index + 1;
    this.moveEndEarlier(t, len + tailLen);
    const out: Effect[] = [];
    if (this.paused) {
      this.paused = null;
      out.push({ type: "paused", on: false }, { type: "duck_ai", on: false }, { type: "set_voice_input", muted: false });
    }
    this.ensureVoice(out);
    out.push({ type: "chime", kind: "round" }, { type: "start_round", index: this.index, round: this.schedule[this.index], first: false });
    return out;
  }

  /** The session ends earlier than planned (the user wrapped up, or skipped to the last rounds). */
  private moveEndEarlier(newEnd: number, roundsSec: number): void {
    const shift = this.endAt - newEnd;
    if (shift <= 0) return;
    this.endAt = newEnd;
    this.endWallMs -= shift * 1000;
    this.closingAt = newEnd - Math.min(this.opts.rest ? 0 : CLOSING_LEAD_SEC, roundsSec / 3);
    this.deadline = newEnd + GRACE_SEC;
    this.wrapped = true;
  }

  /** The user finished the last round early ("Finish"): the closing line now, then close. */
  finishNow(mono: number): Effect[] {
    if (this.phase !== "round") return this.endNow(mono);
    const out = this.endNow(mono);
    this.wrapped = true;
    return out;
  }

  /** The user ends the session: say the closing line now, then close. */
  endNow(mono: number): Effect[] {
    if (this.phase === "done") return [];
    if (this.phase === "setup" || this.phase === "preflight" || this.phase === "countdown") {
      this.phase = "done";
      this.userEnded = true;
      this.voiceOn = false;
      const fin = { type: "finished" as const, reason: "user_ended" as const, at: mono, plannedEnd: mono, wallMs: Date.now() };
      this.finished = fin;
      return [{ type: "close", fade: false }, fin];
    }
    this.userEnded = true;
    const out: Effect[] = [];
    if (this.phase === "round") this.enterClosing(mono, out);
    this.deadline = Math.min(this.deadline, mono + CLOSING_LEAD_SEC + 2);
    return out;
  }

  /**
   * Re-share the time from `mono` to the planned end across the rounds from
   * `this.index` on, in proportion to `weights`. Short rounds (except Lock in)
   * are dropped so nothing flashes by.
   */
  private reflow(mono: number, weights: number[]): void {
    let rounds = this.schedule.slice(this.index).map((r, k) => ({ r, w: weights[k] }));
    const avail = Math.max(0, this.endAt - mono);
    for (;;) {
      const total = rounds.reduce((a, x) => a + x.w, 0) || 1;
      const tooShort = rounds.find((x) => x.r.id !== "lockin" && (x.w / total) * avail < MIN_ROUND_SEC);
      if (!tooShort || rounds.length === 1) break;
      rounds = rounds.filter((x) => x !== tooShort);
    }
    const total = rounds.reduce((a, x) => a + x.w, 0) || 1;
    let t = mono;
    const next = rounds.map(({ r, w }, k) => {
      const len = k === rounds.length - 1 ? this.endAt - t : (w / total) * avail;
      const s = { ...r, start: t, end: t + len, durationSec: len };
      t = s.end;
      return s;
    });
    this.schedule = [...this.schedule.slice(0, this.index), ...next];
  }

  /** See skip(): flexible rounds share the time left; Lock in and the checks keep their planned length. */
  private reflowAfterSkip(mono: number): void {
    const left = this.schedule.slice(this.index);
    const fixed = (id: RoundId) => id === "lockin" || isCheck(id);
    const planned = (r: ScheduledRound) => Math.min(r.durationSec, this.plan?.rounds.find((p) => p.id === r.id)?.durationSec ?? r.durationSec);
    const avail = Math.max(0, this.endAt - mono);
    const fixedSec = left.filter((r) => fixed(r.id)).reduce((a, r) => a + planned(r), 0);
    // Not even room for the fixed rounds: everything shrinks in proportion, as before.
    if (fixedSec > avail) return this.reflow(mono, left.map((r) => r.durationSec));
    let flex = left.filter((r) => !fixed(r.id));
    const flexAvail = avail - fixedSec;
    for (;;) {
      const w = flex.reduce((a, r) => a + r.durationSec, 0) || 1;
      const tooShort = flex.find((r) => (r.durationSec / w) * flexAvail < MIN_ROUND_SEC);
      if (!tooShort) break;
      flex = flex.filter((r) => r !== tooShort);
    }
    const w = flex.reduce((a, r) => a + r.durationSec, 0) || 1;
    const keep = left.filter((r) => fixed(r.id) || flex.includes(r));
    let t = mono;
    const next = keep.map((r) => {
      const len = fixed(r.id) ? planned(r) : (r.durationSec / w) * flexAvail;
      const s = { ...r, start: t, end: t + len, durationSec: len };
      t = s.end;
      return s;
    });
    if (flex.length) {
      // Land exactly on the planned end.
      const last = next[next.length - 1];
      next[next.length - 1] = { ...last, end: this.endAt, durationSec: this.endAt - last.start };
    }
    this.schedule = [...this.schedule.slice(0, this.index), ...next];
    if (!flex.length) this.moveEndEarlier(t, t - mono);
  }

  /** What the screens need. */
  view(mono: number, wallMs: number) {
    const now = this.phase === "round" || this.phase === "closing" ? Math.max(mono, this.endAt - (this.endWallMs - wallMs) / 1000) : mono;
    const r = this.schedule[this.index];
    return {
      phase: this.phase,
      paused: !!this.paused,
      index: this.index,
      rounds: this.schedule,
      round: r ?? null,
      roundProgress: r ? Math.min(1, Math.max(0, (now - r.start) / Math.max(1, r.end - r.start))) : 0,
      sessionRemainingSec: this.phase === "round" || this.phase === "closing" ? Math.max(0, this.endAt - now) : null,
      countdownSec: this.phase === "countdown" ? Math.max(0, this.countdownEnd - mono) : null,
      eventInSec: this.opts.eventStartsAtMs ? Math.max(0, (this.opts.eventStartsAtMs - wallMs) / 1000) : null,
      plan: this.plan,
    };
  }
}
