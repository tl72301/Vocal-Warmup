import { ClockMap, type ClockSample } from "@/lib/audio/clock";
import type { Mode } from "@/lib/conductor/plan";
import { openerWindow } from "@/lib/drills/opener";
import { readOpening, type OpeningRead } from "@/lib/drills/opening";
import type { Thresholds } from "@/lib/scoring/score";

/**
 * A session as "Download my numbers" exports it: times and labels, no words
 * (lib/store/export.ts). The checker reads only this, so anyone's file can be
 * checked without their transcripts.
 */
export interface TimelineEvent {
  /** Session seconds when the app logged it. */
  t: number;
  type: string;
  /** Audio-clock seconds the event refers to (detector events, measurements). */
  at?: number;
  data?: Record<string, number | boolean | string>;
}

export interface ExportedSession {
  mode: Mode;
  lengthMin: number;
  startedAt: string;
  plannedSec: number;
  ranSec: number;
  reason: string;
  timeline: TimelineEvent[];
  thresholds?: Thresholds;
  kind?: string;
  answers?: unknown[];
}

export interface NumbersFile {
  app?: string;
  sessions: ExportedSession[];
}

export interface Span {
  start: number;
  end: number;
}

/** A stretch of sound in session time, with the words heard in it (counts only). */
export interface Sound extends Span {
  words: number;
  /** The partner's transcript asked something. */
  q: boolean;
}

export interface Round {
  id: string;
  /** Session time it started, and when it ended (the next round or the end). */
  start: number;
  end: number;
  plannedSec: number;
  resumed: boolean;
  /** When the voice was told to wrap up the round, if it was. */
  windDown: number | null;
}

/** The session's sounds and rounds in session time, read from its timeline. */
export interface Facts {
  clock: ClockMap;
  /** Audio seconds per real second over the session (1 when healthy). */
  clockRate: number | null;
  ai: Sound[];
  user: Sound[];
  rounds: Round[];
  end: number;
  /** An audio-clock time as session time (the base every sound here is in). */
  sessionTime: (audio: number) => number;
}

/**
 * The session's clock samples (audio time against real time), in session time.
 * A sample's `wall` is the page's clock when it was taken; the event's own `t`
 * is session time, so their difference is the page clock's offset.
 */
export function clockSamples(timeline: readonly TimelineEvent[]): ClockSample[] {
  const events = timeline.filter((e) => e.type === "clock" && e.at !== undefined && typeof e.data?.wall === "number");
  if (!events.length) return fittedSamples(timeline);
  const offsets = events.map((e) => (e.data!.wall as number) - e.t).sort((a, b) => a - b);
  const offset = offsets[offsets.length >> 1];
  return events.map((e) => ({ audio: e.at!, wall: (e.data!.wall as number) - offset }));
}

/**
 * Files from before the clock was logged: a straight line through the voice's
 * starts, which are logged within a tenth of a second of the sound (audio time
 * `at`, session time `t`). It catches a slow clock too, just less finely.
 */
function fittedSamples(timeline: readonly TimelineEvent[]): ClockSample[] {
  const pts = timeline.filter((e) => e.type === "ai_audio_start" && e.at !== undefined).map((e) => [e.at!, e.t] as const);
  if (pts.length < 2) return [];
  const n = pts.length;
  const mx = pts.reduce((a, [x]) => a + x, 0) / n;
  const my = pts.reduce((a, [, y]) => a + y, 0) / n;
  const sxx = pts.reduce((a, [x]) => a + (x - mx) ** 2, 0);
  const rate = sxx > 0 ? pts.reduce((a, [x, y]) => a + (x - mx) * (y - my), 0) / sxx : 1;
  return pts.map(([x]) => ({ audio: x, wall: my + rate * (x - mx) }));
}

export function factsOf(s: Pick<ExportedSession, "timeline">): Facts {
  const tl = s.timeline;
  const clock = new ClockMap(clockSamples(tl));
  const toT = (at: number) => (clock.size >= 2 ? clock.toWall(at) : at);
  const spans = (startType: string, endType: string): Sound[] => {
    const out: Sound[] = [];
    let open: number | null = null;
    for (const e of tl) {
      if (e.at === undefined) continue;
      if (e.type === startType) open = e.at;
      else if (e.type === endType && open !== null) {
        out.push({ start: toT(open), end: toT(e.at), words: 0, q: false });
        open = null;
      }
    }
    return out;
  };
  const ai = spans("ai_audio_start", "ai_audio_end");
  const user = spans("speech_start", "speech_end");
  // Transcript pieces arrive while (or just after) the sound plays: give each to the nearest sound.
  const attach = (sounds: Sound[], type: string) => {
    for (const e of tl) {
      if (e.type !== type) continue;
      const words = Number(e.data?.words ?? 0);
      let best: Sound | null = null;
      let bestGap = 2.5;
      for (const x of sounds) {
        const gap = e.t < x.start ? x.start - e.t : e.t > x.end ? e.t - x.end : 0;
        if (gap < bestGap) {
          bestGap = gap;
          best = x;
        }
      }
      if (best) {
        best.words += words;
        best.q ||= e.data?.q === true;
      }
    }
  };
  attach(ai, "ai_transcript");
  attach(user, "user_transcript");
  const end = tl.find((e) => e.type === "note" && e.data?.finished !== undefined)?.t ?? tl[tl.length - 1]?.t ?? 0;
  const rounds: Round[] = [];
  for (const e of tl) {
    if (e.type === "note" && typeof e.data?.round === "string") {
      const last = rounds[rounds.length - 1];
      // A pause already ended it, if there was one.
      if (last) last.end = Math.min(last.end, e.t);
      rounds.push({ id: e.data.round, start: e.t, end, plannedSec: Number(e.data.plannedSec ?? 0), resumed: e.data.resumed === true, windDown: null });
    }
    if (e.type === "note" && e.data?.action === "pause") {
      const last = rounds[rounds.length - 1];
      if (last && last.end > e.t) last.end = e.t;
    }
    if (e.type === "note" && typeof e.data?.handover === "string") {
      const r = [...rounds].reverse().find((x) => x.id === e.data!.handover);
      if (r && r.windDown === null) r.windDown = e.t;
    }
  }
  return { clock, clockRate: clock.rate, ai, user, rounds, end, sessionTime: toT };
}

/** The round running at session time t. */
export function roundAt(f: Facts, t: number): Round | null {
  for (let i = f.rounds.length - 1; i >= 0; i--) if (f.rounds[i].start <= t) return t < f.rounds[i].end ? f.rounds[i] : null;
  return null;
}

/**
 * The partner's turns: its sounds joined when only a short gap (and none of
 * the user's speech) separates them. A turn is a prompt (something to answer)
 * if it is long, asks something or says four words or more; otherwise it's
 * an "mm-hm".
 */
export interface Turn extends Sound {
  prompt: boolean;
}

export function turnsOf(f: Facts): Turn[] {
  const out: Turn[] = [];
  for (const a of f.ai) {
    const last = out[out.length - 1];
    const userBetween = last && f.user.some((u) => u.start > last.end - 0.05 && u.start < a.start);
    if (last && a.start - last.end < 0.8 && !userBetween) {
      last.end = a.end;
      last.words += a.words;
      last.q ||= a.q;
    } else out.push({ ...a, prompt: false });
  }
  for (const x of out) x.prompt = x.end - x.start >= 1.2 || x.q || x.words >= 4;
  return out;
}

/** A Game speed round that began with an opening, read with the one definition (lib/drills/opening.ts). */
export interface RoundOpening {
  /** The round, and when it (with its resumptions after a pause) ended. */
  round: Round;
  until: number;
  /** The opening has a target length. */
  timed: boolean;
  read: OpeningRead;
}

/**
 * The opening of every Game speed round that asked for one. The scorecard, the scorer and
 * the checker all read it here, from the same sounds, so they can't disagree about what
 * the opening was. `mode` only matters for files from before the target was logged with the ask.
 */
export function openingsOf(timeline: readonly TimelineEvent[], f: Facts, mode?: Mode): RoundOpening[] {
  const out: RoundOpening[] = [];
  const askAt = (t: number) => timeline.find((e) => e.type === "game" && e.data?.step === "ask" && Math.abs(e.t - t) < 0.5);
  const partner = turnsOf(f);
  f.rounds.forEach((r, i) => {
    if (r.id !== "game" || r.resumed) return;
    const ask = askAt(r.start);
    if (ask?.data?.kind !== "opener") return;
    const active: { start: number; end: number; resume?: "carry_on" | "asked_again" | "moved_on" }[] = [{ start: r.start, end: r.end }];
    for (let k = i + 1; k < f.rounds.length && f.rounds[k].id === "game" && f.rounds[k].resumed; k++) {
      const again = askAt(f.rounds[k].start);
      active.push({ start: f.rounds[k].start, end: f.rounds[k].end, resume: again?.data?.carryOn === true ? "carry_on" : again?.data?.kind === "opener" ? "asked_again" : "moved_on" });
    }
    const timed = typeof ask.data.openerMin === "number" || (ask.data.openerMin === undefined && !!mode && openerWindow(mode) !== null);
    const read = readOpening({ askedAt: ask.t, active, user: f.user, partner, timed });
    if (read) out.push({ round: r, until: active[active.length - 1].end, timed, read });
  });
  return out;
}
