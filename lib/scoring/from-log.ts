import type { Mode, RoundId } from "@/lib/conductor/plan";
import type { LogEvent } from "@/lib/events/log";
import { FREEZE_SEC } from "@/lib/game/game-speed";
import { ClockMap } from "@/lib/audio/clock";
import { isBackchannel, joinTranscript, type AiSaid, type Span } from "./backchannel";

/** The session's clock samples, if it logged any (older sessions have none). */
export function clockFromLog(log: LogEvent[]): ClockMap | null {
  const samples = log.filter((e) => e.type === "clock" && e.at !== undefined && typeof e.data?.wall === "number").map((e) => ({ audio: e.at as number, wall: e.data!.wall as number }));
  return samples.length >= 2 ? new ClockMap(samples) : null;
}
import { DEFAULT_THRESHOLDS, type Answer, type Opener, type Sprint, type Thresholds } from "./score";

/**
 * From the event log to the scorer's inputs. Scoring reads only the event log
 * (the event log), so a recorded session can be replayed through the scorer.
 *
 * An answer is a measured response start, plus the user's speech up to the
 * next time the AI (or a drill prompt) starts sounding. In the spoken rounds a
 * backchannel ("mm-hm" while they pause) neither ends an answer nor starts one.
 */

/** Rounds where the live voice talks with the user (backchannels happen here). */
const SPOKEN = new Set<RoundId | null>(["loosen", "game", "lockin", null]);

const words = (s: string) => (s.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length;

export function answersFromLog(log: LogEvent[], t: Thresholds = DEFAULT_THRESHOLDS): Answer[] {
  // Round markers (session-clock ms).
  const rounds: { t: number; id: RoundId }[] = [];
  for (const e of log) {
    const r = e.data?.round;
    if (e.type === "note" && typeof r === "string" && !e.data?.resumed) rounds.push({ t: e.t, id: r as RoundId });
  }
  const roundAt = (tMs: number): RoundId | null => {
    let id: RoundId | null = null;
    for (const r of rounds) if (r.t <= tMs) id = r.id;
    return id;
  };

  // Every audio time in real time, when the session sampled its clocks (the audio clock can run slow).
  const clock = clockFromLog(log);
  const w = (x: number) => (clock ? clock.toWall(x) : x);

  // The user's speech, each stretch with the log time it began.
  const segments: (Span & { t: number })[] = [];
  let open: { at: number; t: number } | null = null;
  for (const e of log) {
    if (e.type === "speech_start" && e.at !== undefined) open = { at: w(e.at), t: e.t };
    if (e.type === "speech_end" && e.at !== undefined && open !== null) {
      segments.push({ start: open.at, end: w(e.at), t: open.t });
      open = null;
    }
  }
  // Pauses (log ms): nothing said while paused is an answer, and a pause ends the answer before it.
  const pauses: { from: number; to: number }[] = [];
  for (const e of log) {
    if (e.type !== "note") continue;
    if (e.data?.action === "pause") pauses.push({ from: e.t, to: Infinity });
    if (e.data?.action === "resume" && pauses.length && pauses[pauses.length - 1].to === Infinity) pauses[pauses.length - 1].to = e.t;
  }
  const paused = (tMs: number) => pauses.some((p) => tMs >= p.from && tMs < p.to);
  // The voice's own words, as counts (never text): tells "mm-hm" from a short question.
  const aiWords = log.filter((e) => e.type === "ai_transcript" && typeof e.data?.words === "number");
  const saidIn = (fromMs: number, toMs: number): AiSaid | null => {
    if (!aiWords.length) return null;
    const hit = aiWords.filter((e) => e.t >= fromMs - 1200 && e.t <= toMs + 300);
    return { words: hit.reduce((a, e) => a + (e.data!.words as number), 0), question: hit.some((e) => e.data?.q === true) };
  };
  const transcripts = log.filter((e) => e.type === "user_transcript" && typeof e.data?.text === "string");
  // The AI's sounds (voice or drill prompt), each with whether it was a backchannel.
  const ai: (Span & { t: number; tEnd: number; backchannel: boolean })[] = [];
  let aiOpen: { at: number; t: number } | null = null;
  for (const e of log) {
    if (e.type === "ai_audio_start" && e.at !== undefined) aiOpen = { at: w(e.at), t: e.t };
    if (e.type === "ai_audio_end" && e.at !== undefined && aiOpen) {
      ai.push({ start: aiOpen.at, end: w(e.at), t: aiOpen.t, tEnd: e.t, backchannel: false });
      aiOpen = null;
    }
  }
  if (aiOpen) ai.push({ start: aiOpen.at, end: Infinity, t: aiOpen.t, tEnd: Infinity, backchannel: false });
  for (const a of ai) a.backchannel = SPOKEN.has(roundAt(a.t)) && isBackchannel(a, segments, saidIn(a.t, a.tEnd));

  const answers: Answer[] = [];
  for (const e of log) {
    if (e.type !== "response_start" || e.at === undefined || typeof e.data?.seconds !== "number") continue;
    if (paused(e.t)) continue;
    const onset = w(e.at);
    const responseSec = clock ? clock.between(e.at - (e.data.seconds as number), e.at) : (e.data.seconds as number);
    const inRound = roundAt(e.t);
    // Carrying on after a backchannel is the same answer, not a new one.
    const before = [...ai].reverse().find((a) => a.end <= onset + 0.05);
    if (before?.backchannel) continue;
    const next = ai.find((a) => a.start > onset && !a.backchannel);
    const end = next ? next.start : Infinity;
    // A pause after the answer began ends it: what's said during or after the pause isn't part of it.
    const cut = pauses.find((p) => p.from > e.t)?.from ?? Infinity;
    const segs = segments.filter((s) => s.end > onset && s.start < end && s.t < cut).map((s) => ({ start: Math.max(s.start, onset), end: Math.min(s.end, end) }));
    const speechSec = segs.reduce((a, s) => a + Math.max(0, s.end - s.start), 0);
    // Onset to the end of their last speech: the span pace is measured over (pauses included).
    const spanSec = segs.length ? Math.max(speechSec, segs[segs.length - 1].end - onset) : 0;
    let longPauses = 0;
    for (let i = 1; i < segs.length; i++) if (segs[i].start - segs[i - 1].end > t.longPauseSec) longPauses++;
    // Transcript fragments arrive a little after the words; give them a short tail.
    const tEnd = Math.min(next ? next.t + 2000 : Infinity, cut);
    const said = transcripts.filter((x) => x.t >= e.t - 1500 && x.t < tEnd);
    // Proof mode's number checks and rests aren't answers: they never count toward a score or the dial.
    if (inRound === "check1" || inRound === "check2" || inRound === "rest") continue;
    // A freeze in Game speed (the voice has already offered to skip it or try another angle) never counts against them.
    if (inRound === "game" && responseSec >= FREEZE_SEC) continue;
    answers.push({
      round: inRound,
      responseSec,
      // Count words once over the joined text: live deltas can split a word in two.
      words: said.length ? words(joinTranscript(said.map((x) => x.data!.text as string))) : null,
      speechSec,
      spanSec,
      longPauses,
    });
  }
  return answers;
}

export function sprintsFromLog(log: LogEvent[]): Sprint[] {
  return log
    .filter((e) => e.type === "sprint_result" && typeof e.data?.count === "number")
    .map((e) => ({ category: String(e.data!.category ?? ""), count: e.data!.count as number, durationSec: Number(e.data!.durationSec ?? 30) }));
}

export function openerFromLog(log: LogEvent[]): Opener | null {
  const e = [...log].reverse().find((x) => x.type === "opener" && typeof x.data?.seconds === "number");
  if (!e) return null;
  const win = e.data!.window as [number, number] | undefined;
  // In real time when the session sampled its clocks and logged the opener's span.
  const clock = clockFromLog(log);
  const { startAt, endAt } = e.data as { startAt?: number; endAt?: number };
  const seconds = clock && typeof startAt === "number" && typeof endAt === "number" ? clock.between(startAt, endAt) : (e.data!.seconds as number);
  return { seconds, window: win ?? [60, 90] };
}

export function scoreInputFromLog(mode: Mode, log: LogEvent[], thresholds?: Thresholds) {
  return { mode, answers: answersFromLog(log, thresholds), sprints: sprintsFromLog(log), opener: openerFromLog(log), thresholds };
}

/**
 * What the user said in Lock in (for the key-point check), from their
 * transcript fragments after the last Lock in round start. GPT-Live sends
 * deltas that carry their own spacing; turn-level transcripts don't.
 */
export function lockInTranscript(log: LogEvent[]): string {
  let from = -1;
  log.forEach((e, i) => {
    if (e.type === "note" && e.data?.round === "lockin") from = i;
  });
  if (from < 0) return "";
  const parts = log
    .slice(from + 1)
    .filter((e) => e.type === "user_transcript" && typeof e.data?.text === "string")
    .map((e) => e.data!.text as string);
  return joinTranscript(parts);
}

/** Proof mode: the longest string said backwards in each check (null when a check didn't run). */
export function proofFromLog(log: LogEvent[]): { before: number | null; after: number | null } | null {
  const results = log.filter((e) => e.type === "proof_result");
  if (!results.length) return null;
  const span = (which: string) => {
    const e = [...results].reverse().find((x) => x.data?.which === which);
    return e && typeof e.data?.span === "number" ? (e.data.span as number) : null;
  };
  return { before: span("before"), after: span("after") };
}
