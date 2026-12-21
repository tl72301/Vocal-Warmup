import { ANSWER_WINDOW_SEC, CUT_IN_AFTER_SEC, FREEZE_SEC, LAST_QUESTION_SEC, OPENER_GRACE_SEC, OPENER_MIN_SEC, START_LEVEL } from "@/lib/game/game-speed";
import { loggedDecisions, openerWindowFor, replayDecisions, type Decisions } from "./replay";
import { factsOf, openingsOf, roundAt, turnsOf, type ExportedSession, type Facts, type NumbersFile, type Round, type RoundOpening, type Sound, type Turn } from "./session";
import { inOpening } from "@/lib/drills/opening";
import { LOCKIN_STALL_SEC, REPLY_MAX_SEC, UNANSWERED_SEC } from "@/lib/session/wind-down";

/**
 * Checks an exported session ("Download my numbers") for the glitches real
 * sessions have shown: an answer that was never measured, an opening that
 * wasn't caught or was cut into, a long answer that was never moved on (or
 * one cut into when no other question could fit), an opening lost to a pause,
 * a silence before the next round or after Lock in's last words, a partner
 * turn that runs long, too few answers for a score, a late end.
 * Decisions are checked twice: as the
 * session ran (its log), and as today's code would decide on the same sounds
 * (lib/check/replay.ts), so a file shows both the bug and whether it is fixed.
 * Pure; times are session seconds.
 */

export type Severity = "problem" | "note";

export interface Finding {
  severity: Severity;
  code: string;
  text: string;
  /** Session time it refers to. */
  t?: number;
}

export interface SessionReport {
  title: string;
  /** About the session itself (the clock, the room, the partner's behaviour): the same whatever the code. */
  notes: Finding[];
  asRan: Finding[];
  today: Finding[];
}

/** Rounds where the partner talks with the user (not the drills run by code). */
const SPOKEN = new Set(["loosen", "game", "lockin"]);
/** How soon after the partner stops an answer must start to count as one. */
const ANSWER_WITHIN_SEC = 6;
/** Matching a measured onset with a heard one. */
const SAME_SEC = 0.15;
/** Silence before the next round, after the partner wrapped up, that a person notices. */
const DEAD_AIR_SEC = 4;
/** A partner turn this long is more than the "one or two short sentences" it is asked for. */
const LONG_TURN_SEC = 12;
/** A sound counts as mid-sentence at a moment when it began this long before it and ran this long past it. */
const CUT_MARGIN_SEC = 0.3;

const ROUND_NAMES: Record<string, string> = { loosen: "Loosen up", speed: "Speed", game: "Game speed", lockin: "Lock in", check1: "Number check", check2: "Number check", rest: "Rest" };

function where(f: Facts, t: number): string {
  const r = roundAt(f, t);
  if (!r) return `${t.toFixed(1)} s`;
  // Timed from the round's start, not from a resume.
  let i = f.rounds.indexOf(r);
  while (i > 0 && f.rounds[i].resumed && f.rounds[i - 1].id === r.id) i--;
  return `${ROUND_NAMES[r.id] ?? r.id} +${(t - f.rounds[i].start).toFixed(1)} s`;
}

const secs = (x: number) => `${Math.round(x)} s`;
/** A wordless sound this soon after the partner starts is likely its own voice from the speakers. */
const ECHO_WITHIN_SEC = 1;
const substantial = (u: Sound) => u.end - u.start >= 1 || u.words >= 2;

/** Speech that carries on from u: it and the sounds after it with gaps under a second ("So, …"). */
function stretchFrom(f: Facts, u: Sound): Sound {
  const out = { ...u };
  for (const x of f.user) {
    if (x.start <= u.start) continue;
    if (x.start - out.end >= 1) break;
    out.end = Math.max(out.end, x.end);
    out.words += x.words;
  }
  return out;
}

/** The user was silent at time t (not talking over the end of the partner's turn). */
function silentAt(f: Facts, t: number): boolean {
  return !f.user.some((u) => u.start < t && u.end > t - 0.1);
}

/** The user's answer to a prompt: the first speech soon after it, before the partner speaks again. */
function answerTo(f: Facts, p: Turn): Sound | null {
  if (!silentAt(f, p.end)) return null;
  const u = f.user.find((x) => x.start >= p.end - 0.05 && x.start - p.end <= ANSWER_WITHIN_SEC);
  if (!u || !substantial(stretchFrom(f, u))) return null;
  if (f.ai.some((a) => a.start > p.end + 0.05 && a.start < u.start)) return null;
  return u;
}

function measuredAt(f: Facts, d: Decisions, t: number) {
  return d.responses.find((r) => Math.abs(f.clock.toWall(r.onset) - t) <= SAME_SEC);
}

/** The level of the prompt the partner was voicing at time t: the last one handed to it before then. */
function askedLevel(d: Decisions, t: number): number {
  let level = START_LEVEL;
  for (const s of d.steps) if ((s.step === "ask" || s.step === "queue" || s.step === "nudge" || s.step === "pick_up") && s.t <= t && typeof s.level === "number") level = s.level;
  return level;
}

/**
 * What the session protects as the opening in a Game speed round that began
 * with one: from the user's first speech after the partner asked for it,
 * through any turn the partner took before it had a fair run (the window's
 * lower bound, or 20 s), to the last speech before the partner's first turn
 * after that. Generous on purpose, like the session itself: nothing in it may
 * be cut into or moved on. It is not the opening's length: a short opening and
 * the replies after it all fall inside it. The opening as measured is read by
 * openingsOf (lib/check/session.ts), for the scorecard and the score alike.
 */
export function protectedStretch(s: ExportedSession, f: Facts, r: Round): { from: number; to: number; early: Turn[]; ended: boolean } | null {
  if (r.resumed) return null;
  const ask = s.timeline.find((e) => e.type === "game" && e.data?.step === "ask" && e.t >= r.start - 0.5 && e.t < r.end);
  if (ask?.data?.kind !== "opener") return null;
  const inRound = turnsOf(f).filter((p) => p.prompt && p.start >= r.start - 0.5 && p.start < r.end);
  // The ask they answered: the partner may have asked again after an echo or a cough cut it short.
  let u0: Sound | null = null;
  for (const p of inRound) if ((u0 = answerTo(f, p))) break;
  if (!u0) return null;
  const fair = openerWindowFor(s, s.timeline, r.start)?.[0] ?? OPENER_MIN_SEC;
  const early = inRound.filter((p) => p.start > u0.start && p.start < u0.start + fair);
  const ends = inRound.find((p) => p.start >= u0.start + fair);
  const until = Math.min(ends?.start ?? r.end, r.end);
  const to = Math.max(u0.end, ...f.user.filter((u) => u.start >= u0.start && u.start < until).map((u) => u.end));
  return { from: u0.start, to, early, ended: !!ends && ends.start < r.end };
}

/**
 * The rest of an opening after a pause, when the session carried it on: from their
 * first speech after the resume to their last before the partner's first turn after that.
 */
function carriedOn(f: Facts, r: Round, prompts: Turn[]): { from: number; to: number } | null {
  const u0 = f.user.find((u) => u.start >= r.start && u.start < r.end);
  if (!u0) return null;
  const ends = prompts.find((p) => p.start > u0.start + 1 && p.start < r.end);
  const until = ends?.start ?? r.end;
  return { from: u0.start, to: Math.max(u0.end, ...f.user.filter((u) => u.start >= u0.start && u.start < until).map((u) => u.end)) };
}

/** The ask a Game speed round (or its resumption) began with. */
const askAt = (d: Decisions, r: Round) => d.steps.find((x) => x.step === "ask" && Math.abs(x.t - r.start) < 0.5);

/** Findings that depend on what the session decided (as it ran, or with today's code). */
export function decisionFindings(s: ExportedSession, f: Facts, d: Decisions): Finding[] {
  const out: Finding[] = [];
  const turns = turnsOf(f);
  const prompts = turns.filter((x) => x.prompt);
  const opening = new Map<Round, ReturnType<typeof protectedStretch>>();
  const measured = openingsOf(s.timeline, f, s.mode);

  // Game speed: the opening and the long answers.
  for (const r of f.rounds.filter((x) => x.id === "game")) {
    const inRound = prompts.filter((p) => p.start >= r.start - 0.5 && p.start < r.end);
    const o = protectedStretch(s, f, r);
    opening.set(r, o);
    // Resumed mid-opening: carried on (today's code), or a new question asked over it.
    const before = f.rounds[f.rounds.indexOf(r) - 1];
    const left = r.resumed && before?.id === "game" ? opening.get(before) : null;
    const carried = left && !left.ended && askAt(d, r)?.carryOn ? carriedOn(f, r, inRound) : null;
    if (left && !left.ended && askAt(d, r) && !askAt(d, r)!.carryOn)
      out.push({ severity: "problem", code: "opening_lost_to_pause", t: r.start, text: `${where(f, r.start)}: you paused ${secs(before.end - left.from)} into your opening; on resume the partner was told to ask a new question instead of letting you finish it.` });
    const openingEnd = o?.to ?? carried?.to ?? r.start;
    // In the round's last stretch no other question fits: no move-on (a cut-in comes 8 s after one, at the latest).
    const lastCall = r.start + r.plannedSec - LAST_QUESTION_SEC;
    for (const m of d.steps.filter((x) => x.step === "move_on" && x.t >= r.start && x.t < r.end && x.t > lastCall + (x.cutIn ? CUT_IN_AFTER_SEC : 0) + 1))
      out.push({ severity: "problem", code: "late_move_on", t: m.t, text: `${where(f, m.t)}: the partner was ${m.cutIn ? "told to cut in" : "asked to move on"} with ${secs(r.start + r.plannedSec - m.t)} left in the round, too late for another question.` });
    if (o) {
      if (!measuredAt(f, d, o.from))
        out.push({ severity: "problem", code: "opening_missed", t: o.from, text: `${where(f, o.from)}: your opening (${secs(o.to - o.from)}) wasn't measured as an answer, so the next answer would be taken for the opening.` });
      const window = openerWindowFor(s, s.timeline, r.start);
      const top = (window?.[1] ?? Math.min(...ANSWER_WINDOW_SEC[s.mode]) + 30) + OPENER_GRACE_SEC;
      for (const m of d.steps.filter((x) => x.step === "move_on" && x.t >= o.from && x.t <= o.to + 1)) {
        if (m.cutIn) out.push({ severity: "problem", code: "opening_cut_in", t: m.t, text: `${where(f, m.t)}: the partner was told to cut in ${secs(m.t - o.from)} into your opening.` });
        else if (m.t - o.from < top - 1) out.push({ severity: "problem", code: "opening_moved_on", t: m.t, text: `${where(f, m.t)}: the partner was asked to move on ${secs(m.t - o.from)} into your opening (allowed from ${secs(top)}).` });
      }
    }
    // Answers to the questions after the opening.
    for (let i = 0; i < inRound.length; i++) {
      const p = inRound[i];
      if (p.start < openingEnd) continue;
      const u = answerTo(f, p);
      if (!u) continue;
      const nextPrompt = inRound.slice(i + 1).find((x) => x.start > u.start);
      const until = Math.min(nextPrompt?.start ?? r.end, r.end);
      const talkEnd = Math.max(u.end, ...f.user.filter((x) => x.start >= u.start && x.start < until).map((x) => x.end));
      const level = askedLevel(d, p.start);
      const window = ANSWER_WINDOW_SEC[s.mode][level - 1];
      const room = Math.min(until, r.windDown ?? r.end, lastCall) - u.start;
      const roomToCut = Math.min(until, r.windDown ?? r.end, lastCall + CUT_IN_AFTER_SEC) - u.start;
      const moves = d.steps.filter((x) => x.step === "move_on" && x.t >= u.start && x.t <= talkEnd + 1);
      for (const m of moves)
        if (m.t - u.start < window - 1.5) out.push({ severity: "problem", code: "moved_on_early", t: m.t, text: `${where(f, m.t)}: the partner was asked to move on ${secs(m.t - u.start)} into an answer (window ${secs(window)}).` });
      // Past its window (with a little slack for the next tick), the partner should be asked to move on,
      // and if they're still going 8 s later, to cut in; unless the round is in its last stretch.
      const ran = talkEnd - u.start;
      if (ran >= window + 3 && room >= window + 3 && !moves.length)
        out.push({ severity: "problem", code: "long_answer", t: u.start, text: `${where(f, u.start)}: an answer ran ${secs(ran)} and the partner was never asked to move on (window ${secs(window)}).` });
      else if (ran >= window + CUT_IN_AFTER_SEC + 3 && roomToCut >= window + CUT_IN_AFTER_SEC + 3 && moves.length && !moves.some((m) => m.cutIn))
        out.push({ severity: "problem", code: "no_cut_in", t: moves[0].t, text: `${where(f, moves[0].t)}: an answer ran ${secs(ran)}; the partner was asked to move on but never told to cut in.` });
    }
  }

  // Every answer to a real question in a spoken round should be measured (the opening is reported above).
  for (const p of prompts) {
    const r = roundAt(f, p.end);
    if (!r || !SPOKEN.has(r.id)) continue;
    const u = answerTo(f, p);
    if (!u || [...opening.values()].some((o) => o && Math.abs(o.from - u.start) < 0.05)) continue;
    if (!measuredAt(f, d, u.start))
      out.push({ severity: "problem", code: "answer_missed", t: u.start, text: `${where(f, u.start)}: you answered ${(u.start - p.end).toFixed(1)} s after the partner's question, but no answer was measured.` });
  }

  // Silence at a round's end: the partner wrapped up, asked nothing, and nobody spoke until the next round.
  for (let i = 0; i + 1 < f.rounds.length; i++) {
    const r = f.rounds[i];
    const n = f.rounds[i + 1];
    if (r.windDown === null || n.id === r.id || n.resumed) continue;
    // Today's code (or the session) may have started the next round early.
    const at = d.advances.find((x) => x.round === r.id && x.t >= r.windDown! - 0.5 && x.t <= n.start + 0.5)?.t ?? n.start;
    // A breath or a click from the mic doesn't break a silence.
    const sounds = [...f.ai.map((a) => ({ ...a, ai: true })), ...f.user.filter(substantial).map((u) => ({ ...u, ai: false }))].filter((x) => x.start < at);
    const voice = sounds.filter((x) => x.ai);
    if (!voice.length) continue;
    const w = voice.reduce((a, b) => (b.end > a.end ? b : a));
    if (w.start < r.windDown || w.q) continue;
    // Speech after the wrap-up is owed a response, unless it was a short reply to it ("thanks!").
    const after = sounds.filter((x) => !x.ai && x.end > w.end + 0.3);
    // The session times a reply from the first sound the mic picked up after the wrap-up, a breath included.
    const from = Math.min(...f.user.filter((u) => u.end > w.end + 0.3 && u.start < at).map((x) => x.start));
    const to = Math.max(w.end, ...after.map((x) => x.end));
    const owed = after.length > 0 && (from < w.end - 0.2 || to - from > REPLY_MAX_SEC);
    // More than a short reply is owed a response; with none, the next round starts a few seconds later.
    if (at - to < (owed ? UNANSWERED_SEC + 0.5 : DEAD_AIR_SEC)) continue;
    const whose = !after.length ? "the partner wrapped up" : owed ? "what you said after the partner's wrap-up" : "your reply to the partner's wrap-up";
    out.push({ severity: "problem", code: "dead_air", t: to, text: `${where(f, to)}: ${secs(at - to)} of silence after ${whose}, before ${ROUND_NAMES[n.id] ?? n.id} started.` });
  }

  // Silence at the end of Lock in: the partner reflected back what they said, then nothing until the closing line.
  const lastRound = f.rounds[f.rounds.length - 1];
  if (lastRound?.id === "lockin") {
    let i = f.rounds.length - 1;
    while (i > 0 && f.rounds[i].resumed && f.rounds[i - 1].id === "lockin") i--;
    const lockStart = f.rounds[i].start;
    const said = f.user.filter((u) => substantial(u) && u.start >= lockStart && u.start < lastRound.end);
    // The closing line (today's code may bring it forward), Finish or End, or the session's end.
    const ends = s.timeline.filter((e) => e.type === "note" && e.t >= lockStart && (e.data?.closing === true || e.data?.action === "skip" || e.data?.action === "end")).map((e) => e.t);
    const at = Math.min(f.end, ...ends, ...d.closes.filter((t) => t >= lockStart));
    const turns = said.length ? turnsOf(f).filter((p) => p.prompt && p.start >= said[0].start && p.start < at) : [];
    const w = turns[turns.length - 1];
    if (w && !w.q && w.end < at) {
      const after = f.user.filter((u) => substantial(u) && u.end > w.end + 0.3 && u.start < at);
      const from = Math.min(...after.map((x) => x.start));
      const to = Math.max(w.end, ...after.map((x) => x.end));
      const owed = after.length > 0 && (from < w.end - 0.2 || to - from > REPLY_MAX_SEC);
      if (!owed && at - to >= DEAD_AIR_SEC)
        out.push({ severity: "problem", code: "lockin_silence", t: to, text: `${where(f, to)}: ${secs(at - to)} of silence after the partner answered your Lock in, before the warm-up closed.` });
    }
    // They had the last word and nothing came back at all: the round's remaining time in silence.
    const last = said[said.length - 1];
    if (last && !f.ai.some((a) => a.end > last.end + 0.3 && a.start < at) && at - last.end >= LOCKIN_STALL_SEC + 2)
      out.push({ severity: "problem", code: "lockin_silence", t: last.end, text: `${where(f, last.end)}: ${secs(at - last.end)} of silence after you finished, before the warm-up closed.` });
  }

  // Enough Game speed answers for a Warm-up score (across a pause, too).
  for (const r of f.rounds.filter((x) => x.id === "game" && !x.resumed)) {
    // The same answers the score counts: the opening, what carried it on and a false start before it aren't among them.
    const o = measured.find((x) => x.round === r)?.read ?? null;
    let end = r.end;
    for (let i = f.rounds.indexOf(r) + 1; i < f.rounds.length && f.rounds[i].id === "game" && f.rounds[i].resumed; i++) end = f.rounds[i].end;
    const answers = d.responses.filter((x) => {
      const t = f.sessionTime(x.onset);
      return t >= r.start && t < end && !x.backchannel && x.seconds < FREEZE_SEC && !inOpening(o, t);
    });
    if (answers.length < 3) out.push({ severity: "note", code: "few_answers", t: r.start, text: `Game speed: ${answers.length} answer${answers.length === 1 ? "" : "s"} measured after the opening (a Warm-up score needs 3).` });
  }
  return out.sort((a, b) => (a.t ?? 0) - (b.t ?? 0));
}

/** The opening as measured: its length, and every partner turn taken while it was still going. */
function openingNotes(f: Facts, x: RoundOpening): Finding[] {
  const o = x.read.opening;
  if (!o) return [];
  const out: Finding[] = [];
  const how = (pause: number | null) => (pause === null ? "over you" : `after a ${pause.toFixed(1)} s pause`);
  // Paused and carried on: both halves. Interrupted by the partner: said in its own note.
  const halves = o.paused && o.parts.length >= 2 ? ` (${secs(o.parts[0].end - o.parts[0].start)} before the pause and ${secs(o.seconds - (o.parts[0].end - o.parts[0].start))} after it)` : "";
  const ended =
    o.endedBy === "partner" && o.closing
      ? `; the partner spoke ${o.closing.afterPauseSec === null ? "over its end" : `${o.closing.afterPauseSec.toFixed(1)} s after you stopped`}`
      : o.endedBy === "pause"
        ? "; a pause ended it"
        : o.endedBy === "round"
          ? "; the round ended with it"
          : "";
  out.push({ severity: "note", code: "opening", t: o.from, text: `${where(f, o.from)}: your opening ran ${secs(o.seconds)}${halves}${ended}.` });
  for (const p of o.interruptions)
    out.push({ severity: "note", code: "partner_in_opening", t: p.turn.start, text: `${where(f, p.turn.start)}: the partner spoke ${secs(p.intoSec)} into your opening (${how(p.afterPauseSec)}) and you carried on with it.` });
  return out;
}

/** Findings about the session itself: its timing, clock, room and partner. */
export function sessionNotes(s: ExportedSession, f: Facts): Finding[] {
  const out: Finding[] = [];
  if (s.reason === "time" && Math.abs(s.ranSec - s.plannedSec) > 10) out.push({ severity: "problem", code: "off_time", text: `It ended ${secs(s.ranSec - s.plannedSec)} off its plan (ran ${secs(s.ranSec)} of ${secs(s.plannedSec)}).` });
  if (f.clockRate !== null && f.clockRate < 0.97) out.push({ severity: "note", code: "slow_clock", text: `The audio clock ran ${Math.round((1 - f.clockRate) * 100)}% slow (measurements are corrected for it).` });
  // A few words at most: the voice's own words can come back transcribed.
  const blips = f.user.filter((u) => u.end - u.start < 1.2 && u.words <= 3 && f.ai.some((a) => u.start >= a.start && u.start <= a.start + ECHO_WITHIN_SEC && a.end > u.start));
  if (blips.length) out.push({ severity: "note", code: "echo", t: blips[0].start, text: `${blips.length} short sound${blips.length === 1 ? "" : "s"} from the mic just as the partner began, of a few words at most (likely its own voice from the speakers), first at ${where(f, blips[0].start)}.` });
  // The partner is asked for one or two short sentences; a long turn in a spoken round leaves the user listening.
  const long = turnsOf(f).filter((p) => p.end - p.start >= LONG_TURN_SEC && SPOKEN.has(roundAt(f, p.start)?.id ?? ""));
  if (long.length) {
    const top = long.reduce((a, b) => (b.end - b.start > a.end - a.start ? b : a));
    out.push({ severity: "note", code: "long_turn", t: top.start, text: `The partner talked for ${secs(LONG_TURN_SEC)} or more ${long.length} time${long.length === 1 ? "" : "s"}, longest ${secs(top.end - top.start)} at ${where(f, top.start)}.` });
  }
  // The closing line asked for while the partner was mid-sentence: its last words were cut off.
  const closing = s.timeline.find((e) => e.type === "note" && e.data?.closing === true && e.data?.voice === true);
  if (closing && f.ai.some((a) => a.start < closing.t - CUT_MARGIN_SEC && a.end > closing.t + CUT_MARGIN_SEC))
    out.push({ severity: "note", code: "closing_cut", t: closing.t, text: `${where(f, closing.t)}: the closing line came while the partner was mid-sentence.` });
  const ducks = s.timeline.filter((e) => e.type === "note" && e.data?.bargeInDuck === true);
  if (ducks.length) out.push({ severity: "note", code: "barge_mute", t: ducks[0].t, text: `The partner was muted on this device ${ducks.length} time${ducks.length === 1 ? "" : "s"} because you seemed to talk over it, first at ${where(f, ducks[0].t)}.` });
  for (const x of openingsOf(s.timeline, f, s.mode)) out.push(...openingNotes(f, x));
  // Long silences from the partner after the user finished, in the rounds it talks in.
  let shown = 0;
  for (const u of f.user) {
    const r = roundAt(f, u.end);
    if (!r || !SPOKEN.has(r.id) || u.end - u.start < 1.5) continue;
    const nextAi = f.ai.find((a) => a.start > u.end);
    const nextUser = f.user.find((x) => x.start > u.end);
    if (!nextAi || (nextUser && nextUser.start < nextAi.start) || nextAi.start > r.end) continue;
    const gap = nextAi.start - u.end;
    if (gap >= 6 && shown++ < 3) out.push({ severity: "note", code: "partner_silent", t: u.end, text: `${where(f, u.end)}: the partner was silent for ${secs(gap)} after you finished.` });
  }
  for (const e of s.timeline) {
    if (e.type === "voice_closed" && e.data?.reason && e.data.reason !== "close_requested")
      out.push({ severity: "note", code: "voice_closed", t: e.t, text: `${where(f, e.t)}: the voice connection ended on its own (${e.data.reason}).` });
    if (e.type === "error") out.push({ severity: "note", code: "error", t: e.t, text: `${where(f, e.t)}: error ${e.data?.code ?? "unknown"}.` });
  }
  return out;
}

export function checkSession(s: ExportedSession): SessionReport {
  const date = s.startedAt.replace("T", " ").slice(0, 16);
  const name = s.mode === "quick" ? "Something else" : s.mode[0].toUpperCase() + s.mode.slice(1);
  const title = `${name}, ${s.lengthMin} min, ${date} UTC: ran ${secs(s.ranSec)} of ${secs(s.plannedSec)} (${s.reason.replace("_", " ")})`;
  // Files from before timelines were exported can't be checked.
  if (!Array.isArray(s.timeline)) return { title, notes: [{ severity: "note", code: "no_timeline", text: "No timeline in this file (exported by an older version): nothing to check." }], asRan: [], today: [] };
  const f = factsOf(s);
  return { title, notes: sessionNotes(s, f), asRan: decisionFindings(s, f, loggedDecisions(s)), today: decisionFindings(s, f, replayDecisions(s)) };
}

export function checkFile(file: NumbersFile): SessionReport[] {
  return file.sessions.filter((s) => (s.kind ?? "warmup") === "warmup").map(checkSession);
}

/** Problems today's code still has (the ones to fix). */
export function openProblems(r: SessionReport): Finding[] {
  return [...r.notes, ...r.today].filter((x) => x.severity === "problem");
}

export function formatReport(reports: SessionReport[]): string {
  const line = (x: Finding) => `    ${x.severity === "problem" ? "✗" : "·"} ${x.text}`;
  const out: string[] = [];
  reports.forEach((r, i) => {
    out.push(`Session ${i + 1}: ${r.title}`);
    for (const x of r.notes) out.push(line(x));
    const same = JSON.stringify(r.asRan.map((x) => x.text)) === JSON.stringify(r.today.map((x) => x.text));
    if (same) {
      out.push("  As it ran, and with today's code:");
      out.push(...(r.today.length ? r.today.map(line) : ["    ✓ nothing wrong found"]));
    } else {
      out.push("  As it ran:");
      out.push(...(r.asRan.length ? r.asRan.map(line) : ["    ✓ nothing wrong found"]));
      out.push("  With today's code:");
      out.push(...(r.today.length ? r.today.map(line) : ["    ✓ nothing wrong found"]));
    }
    out.push("");
  });
  return out.join("\n");
}
