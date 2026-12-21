import { builtinBank, generalBank } from "@/content/game";
import { QUESTION_SETS, type QuestionSet } from "@/lib/plan/cue";
import type { QuestionBank } from "@/lib/plan/types";
import { AiSpeechTracker, type DetectorEvent } from "@/lib/audio/detectors";
import { TurnTracker } from "@/lib/audio/turns";
import type { ClockSample } from "@/lib/audio/clock";
import { openerWindow } from "@/lib/drills/opener";
import { GameSpeed, type GameStep } from "@/lib/game/game-speed";
import { DEFAULT_THRESHOLDS } from "@/lib/scoring/score";
import { readResponse, type AiWords } from "@/lib/session/respond";
import { CLOSING_LEAD_SEC } from "@/lib/conductor/conductor";
import { exchangeDone, leftUnanswered, lockInDone, readyTurnEnded } from "@/lib/session/wind-down";
import { clockSamples, type ExportedSession } from "./session";

/** One measured response start, as the session acted on it. */
export interface ResponseDecision {
  /** Session time it was measured. */
  t: number;
  /** The user's onset (audio clock) and seconds after the AI sound (audio seconds). */
  onset: number;
  seconds: number;
  backchannel: boolean;
}

/** One Game speed step the session acted on (the voice was told), at session time t. */
export interface StepDecision {
  t: number;
  step: string;
  kind?: string;
  level?: number;
  cutIn?: boolean;
  from?: number;
  to?: number;
  why?: string;
  replace?: boolean;
  carryOn?: boolean;
}

/** A round handed over early because its last exchange was done (session time). */
export interface AdvanceDecision {
  t: number;
  round: string;
}

export interface Decisions {
  source: "as it ran" | "today's code";
  responses: ResponseDecision[];
  steps: StepDecision[];
  advances: AdvanceDecision[];
  /** Lock in closed once its last exchange was done (session time). */
  closes: number[];
}

/** What the session did, as its log shows. */
export function loggedDecisions(s: ExportedSession): Decisions {
  const responses: ResponseDecision[] = [];
  const steps: StepDecision[] = [];
  const advances: AdvanceDecision[] = [];
  const closes: number[] = [];
  for (const e of s.timeline) {
    if (e.type === "note" && typeof e.data?.advance === "string") advances.push({ t: e.t, round: e.data.advance });
    if (e.type === "note" && e.data?.lockinDone === true) closes.push(e.t);
    if (e.type === "response_start" && e.at !== undefined) responses.push({ t: e.t, onset: e.at, seconds: Number(e.data?.seconds ?? 0), backchannel: false });
    if (e.type === "note" && e.data?.backchannel === true && responses.length) responses[responses.length - 1].backchannel = true;
    if (e.type === "game" && typeof e.data?.step === "string") steps.push({ t: e.t, ...(e.data as Omit<StepDecision, "t">) });
  }
  return { source: "as it ran", responses, steps, advances, closes };
}

const TICK_SEC = 0.1;

/**
 * What today's code would have done with the same sounds: the logged detector
 * events go through today's turn tracker, response reading and Game speed
 * engine, with the session's own clock samples, transcript counts and rounds.
 * The question bank is the built-in one for the mode (the engine's decisions
 * depend on levels and kinds, not on the questions' words).
 */
export function replayDecisions(s: ExportedSession): Decisions {
  const responses: ResponseDecision[] = [];
  const steps: StepDecision[] = [];
  const advances: AdvanceDecision[] = [];
  const closes: number[] = [];

  // The AI tracker, rebuilt from the logged segments (the frames behind them aren't exported).
  const ai = new AiSpeechTracker();
  // The live tracker knows a sound's last loud frame before it announces the end (after a hangover), so a
  // reply that starts in that window is measured; the replay takes that frame from the logged end.
  const aiOpen = (start: number | null, lastActive = Infinity) => {
    (ai as unknown as { open: unknown }).open = start === null ? null : { start, lastActive, activeSec: 1, confirmed: true };
  };
  const turns = new TurnTracker(ai);

  const clock: ClockSample[] = [];
  const userSpeech: { start: number; end: number }[] = [];
  let speechOpen: number | null = null;
  let aiOpenAt: number | null = null;
  let lastAiSound: { start: number; end: number } | null = null;
  const aiSaid: AiWords[] = [];
  let userSpeaking = false;
  let aiSpeaking = false;
  let aiLastStart: number | null = null;
  let aiLastEnd: number | null = null;

  let game: GameSpeed | null = null;
  let paused = false;
  let windingDown = false;
  let gameAskHeard = false;
  let gameAskAt = 0;
  let roundStart = 0;
  let roundSec = 1;
  let roundId: string | null = null;
  // The round's end: the heads-up to the voice, and when the user last spoke.
  let handoverAt: number | null = null;
  let userLastAt: number | null = null;
  let userFrom: number | null = null;
  // Lock in as the last round: when the user first spoke, for how long, and whether the voice's last words ended on "ready".
  const rounds = s.timeline.filter((e) => e.type === "note" && typeof e.data?.round === "string");
  const lockLast = rounds.length > 0 && rounds[rounds.length - 1].data?.round === "lockin";
  let lock: { firstAt: number | null; spokeSec: number; readySaid: boolean } | null = null;
  let aiSaidReady = false;
  let closingAt: number | null = null;

  // The audio clock's reading at session time t, from the samples so far.
  const audioNow = (t: number): number => {
    const n = clock.length;
    if (!n) return t;
    const last = clock[n - 1];
    const prev = n > 1 ? clock[n - 2] : null;
    const rate = prev && last.wall > prev.wall ? (last.audio - prev.audio) / (last.wall - prev.wall) : 1;
    return last.audio + (t - last.wall) * rate;
  };
  const toMono = (t: number, at: number) => t - (audioNow(t) - at);

  const run = (out: GameStep[], t: number) => {
    for (const st of out) {
      switch (st.type) {
        case "ask":
          gameAskHeard = false;
          gameAskAt = t;
          steps.push({ t, step: "ask", kind: st.prompt.kind, level: st.prompt.level, ...(st.carryOn ? { carryOn: true } : {}) });
          break;
        case "queue":
          if (!windingDown) steps.push({ t, step: "queue", kind: st.prompt.kind, level: st.prompt.level, replace: !!st.replace });
          break;
        case "nudge":
          if (!windingDown) steps.push({ t, step: "nudge", level: st.prompt?.level });
          break;
        case "pick_up":
          if (!windingDown) steps.push({ t, step: "pick_up", kind: st.prompt.kind, level: st.prompt.level });
          break;
        case "move_on":
          if (!windingDown) steps.push({ t, step: "move_on", cutIn: st.cutIn });
          break;
        case "offer_end":
          steps.push({ t, step: "offer_end" });
          break;
        case "level":
          steps.push({ t, step: "level", from: st.from, to: st.to, why: st.why });
          break;
      }
    }
  };

  const tick = (now: number) => {
    if (userSpeaking) userLastAt = now;
    if (game && aiSpeaking && aiLastStart !== null && now - Math.max(aiLastStart, gameAskAt) >= 1.0) gameAskHeard = true;
    if (game && !paused) run(game.tick({ now, userSpeaking, aiSpeaking, aiLastEnd, aiLastStart, progress: 0, roundProgress: (now - roundStart) / Math.max(1, roundSec), roundLeftSec: roundStart + roundSec - now }), now);
    // Once the voice has wrapped up the round and both are quiet, the next round starts (once per round).
    if (!paused && roundId !== null && handoverAt !== null) {
      const from = aiLastStart;
      const aiAsked = from !== null && aiSaid.some((w) => w.q && w.t >= from - 0.5);
      const state = { now, handoverAt, userSpeaking, aiSpeaking, userLastAt, userFrom, aiStart: aiLastStart, aiEnd: aiLastEnd, aiAsked };
      if (exchangeDone(state) || leftUnanswered(state)) {
        advances.push({ t: now, round: roundId });
        handoverAt = null;
      }
    }
    // Lock in, the last round: the closing line once the voice has reflected back what they said.
    if (lock && !paused && closingAt === null && now < roundStart + roundSec - CLOSING_LEAD_SEC - 2) {
      if (userSpeaking) {
        if (lock.firstAt === null) lock.firstAt = now;
        lock.spokeSec += TICK_SEC;
      }
      const from = aiLastStart;
      const aiAsked = from !== null && aiSaid.some((w) => w.q && w.t >= from - 0.5);
      if (readyTurnEnded({ now, aiSpeaking, aiStart: aiLastStart, aiEnd: aiLastEnd, aiSaidReady, userFirstAt: lock.firstAt })) lock.readySaid = true;
      const state = { now, userSpeaking, aiSpeaking, userFirstAt: lock.firstAt, userSpokeSec: lock.spokeSec, userLastAt, userFrom, aiStart: aiLastStart, aiEnd: aiLastEnd, aiAsked, aiSaidReady, readySaid: lock.readySaid };
      if (lockInDone(state)) {
        closes.push(now);
        closingAt = now;
      }
    }
  };

  const feed = (e: DetectorEvent, t: number) => {
    for (const m of turns.push(e)) {
      if (m.kind !== "response") continue;
      const r = readResponse({ onset: m.onset, seconds: m.seconds, clock, userSpeech, speechOpen, aiOpenAt, lastAiSound, aiSaid, monoNow: t, audioNow: audioNow(t), inGame: !!game });
      responses.push({ t, onset: m.onset, seconds: m.seconds, backchannel: r.backchannel });
      if (game && !paused && !r.backchannel && gameAskHeard) run(game.onResponse(r.seconds, t, r.voiceFrom), t);
    }
  };

  const tl = s.timeline;
  const samples = clockSamples(tl);
  // Each AI sound's logged end (back-dated to its last loud frame), by its start.
  const aiEndAfter = new Map<(typeof tl)[number], number>();
  let openStart: (typeof tl)[number] | null = null;
  for (const e of tl) {
    if (e.at === undefined) continue;
    if (e.type === "ai_audio_start") openStart = e;
    else if (e.type === "ai_audio_end" && openStart) {
      aiEndAfter.set(openStart, e.at);
      openStart = null;
    }
  }
  let next = tl.length ? tl[0].t : 0;
  for (const e of tl) {
    for (; next + TICK_SEC <= e.t; next += TICK_SEC) tick(next);
    const t = e.t;
    const at = e.at;
    switch (e.type) {
      case "clock":
        // In session time, like every other time here.
        if (at !== undefined && typeof e.data?.wall === "number") clock.push(samples[clock.length]);
        break;
      case "speech_start":
        if (at === undefined) break;
        speechOpen = at;
        // As the controller does: speech after the voice's last sound begins a new reply.
        if (!userSpeaking && !(userFrom !== null && aiLastEnd !== null && userFrom >= aiLastEnd)) userFrom = toMono(t, at);
        userSpeaking = true;
        feed({ type: "speech_start", at } as DetectorEvent, t);
        break;
      case "speech_end":
        if (at === undefined) break;
        if (speechOpen !== null) userSpeech.push({ start: speechOpen, end: at });
        speechOpen = null;
        userSpeaking = false;
        feed({ type: "speech_end", at } as DetectorEvent, t);
        break;
      case "ai_audio_start":
        if (at === undefined) break;
        aiOpen(at, aiEndAfter.get(e) ?? Infinity);
        aiOpenAt = at;
        aiSpeaking = true;
        aiLastStart = toMono(t, at);
        feed({ type: "ai_audio_start", at } as DetectorEvent, t);
        break;
      case "ai_audio_end": {
        if (at === undefined) break;
        const start = aiOpenAt ?? at;
        ai.segments.push({ start, end: at } as (typeof ai.segments)[number]);
        aiOpen(null);
        lastAiSound = { start, end: at };
        aiOpenAt = null;
        aiSpeaking = false;
        aiLastEnd = toMono(t, at);
        feed({ type: "ai_audio_end", at, startedAt: start } as DetectorEvent, t);
        break;
      }
      case "ai_transcript":
        aiSaid.push({ t, words: Number(e.data?.words ?? 0), q: e.data?.q === true });
        aiSaidReady = e.data?.ready === true;
        break;
      case "note": {
        const d = e.data ?? {};
        if (typeof d.round === "string") {
          if (d.round !== "game" || d.resumed !== true) game = null;
          roundStart = t;
          roundSec = Number(d.plannedSec ?? 1);
          roundId = d.round;
          handoverAt = null;
          if (d.round !== "lockin") lock = null;
          else if (d.resumed !== true || !lock) {
            lock = lockLast ? { firstAt: null, spokeSec: 0, readySaid: false } : null;
            aiSaidReady = false;
          }
          if (d.round === "game") {
            if (d.resumed === true && game) run((game as GameSpeed).resume(t), t);
            else {
              windingDown = false;
              const window = openerWindowFor(s, tl, t);
              game = new GameSpeed({ mode: s.mode, bank: bankFor(s, tl, t), thresholds: s.thresholds ?? DEFAULT_THRESHOLDS, sharpSec: null, openerWindow: window });
              run(game.start(t), t);
            }
          }
        }
        if (d.handover === "game") windingDown = true;
        // The next round is never a number check or a rest here: those never start early.
        if (typeof d.handover === "string" && d.next !== "check1" && d.next !== "check2" && d.next !== "rest") handoverAt = t;
        if (d.action === "pause") paused = true;
        if (d.closing === true) closingAt = closingAt ?? t;
        if (d.action === "resume") {
          paused = false;
          windingDown = false;
          handoverAt = null;
        }
        break;
      }
    }
  }
  return { source: "today's code", responses, steps, advances, closes };
}

/**
 * A bank shaped like the one the round ran on: the general set the session logged, or the mode's
 * built-in questions (a material bank has their shape); an opening only if the round began with one.
 */
function bankFor(s: ExportedSession, tl: ExportedSession["timeline"], t: number): QuestionBank {
  const set = [...tl].reverse().find((e) => e.type === "note" && e.t <= t + 0.5 && typeof e.data?.set === "string")?.data?.set;
  const general = typeof set === "string" && (QUESTION_SETS as readonly string[]).includes(set);
  const preset = builtinBank(s.mode);
  const base: QuestionBank = general ? generalBank(set as QuestionSet) : { source: "builtin", context: "", opener: preset.opener, questions: preset.questions, keyPoints: [] };
  const ask = tl.find((e) => e.type === "game" && e.data?.step === "ask" && Math.abs(e.t - t) < 0.5);
  return ask && ask.data?.kind !== "opener" ? { ...base, opener: "" } : base;
}

/** The opening's window as logged with the round's first question. */
export function openerWindowFor(s: ExportedSession, tl: ExportedSession["timeline"], t: number): [number, number] | null {
  const ask = tl.find((e) => e.type === "game" && e.data?.step === "ask" && Math.abs(e.t - t) < 0.5);
  if (ask && typeof ask.data?.openerMin === "number" && typeof ask.data?.openerMax === "number") return [ask.data.openerMin, ask.data.openerMax];
  // Older sessions: Interview's window is fixed; Presentation's is taken at the default target; Something else has none.
  return openerWindow(s.mode);
}
