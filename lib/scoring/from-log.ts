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
  // The browser wouldn't play the partner's voice (until the user tapped Enable sound): nothing was heard to answer.
  const unheard: { from: number; to: number }[] = [];
  for (const e of log) {
    if (e.type !== "note") continue;
    if (e.data?.sound === "blocked") unheard.push({ from: e.t, to: Infinity });
    if (e.data?.sound === "on" && unheard.length && unheard[unheard.length - 1].to === Infinity) unheard[unheard.length - 1].to = e.t;
  }
  // The microphone stopped (unplugged, Bluetooth dropped): an answer it cut off wasn't heard to its end.
  const micEnds = log.filter((e) => e.type === "error" && e.data?.code === "mic_ended").map((e) => e.t);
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

  // Each start of an answer, with the stretch of log time its transcript can come from.
  type Window = { from: number; t: number; to: number; partnerEnd: number; answer: Answer | null };
  const windows: Window[] = [];
  for (const e of log) {
    if (e.type !== "response_start" || e.at === undefined || typeof e.data?.seconds !== "number") continue;
    if (paused(e.t) || unheard.some((u) => e.t >= u.from && e.t < u.to)) continue;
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
    // Transcript fragments arrive a little after the words: a short tail after the partner's next turn begins,
    // and a short lookback before this start was logged.
    const window: Window = { from: e.t - 1500, t: e.t, to: Math.min(next ? next.t + 2000 : Infinity, cut), partnerEnd: next ? next.tEnd : Infinity, answer: null };
    windows.push(window);
    // Not an answer (its window still claims its own words, so they aren't counted in the answer before it):
    // a mic that stopped mid-answer, Proof mode's checks and rests, and a freeze in Game speed
    // (the voice has already offered to skip it or try another angle).
    if (micEnds.some((m) => m >= e.t && (!next || m < next.t))) continue;
    if (inRound === "check1" || inRound === "check2" || inRound === "rest") continue;
    if (inRound === "game" && responseSec >= FREEZE_SEC) continue;
    window.answer = { round: inRound, responseSec, words: null, speechSec, spanSec, longPauses };
  }

  // Each fragment counts toward one answer at most. Where an answer's tail meets the next one's lookback, it
  // belongs to the later answer once it arrived after the partner's turn between them ended, or after the later
  // answer was logged; before that it's a late piece of the earlier one.
  const said = new Map<Window, string[]>();
  for (const x of transcripts) {
    const hits = windows.filter((win) => x.t >= win.from && x.t < win.to);
    if (!hits.length) continue;
    let owner = hits[0];
    for (const later of hits.slice(1)) if (x.t >= Math.min(later.t, owner.partnerEnd)) owner = later;
    said.set(owner, [...(said.get(owner) ?? []), x.data!.text as string]);
  }
  const answers: Answer[] = [];
  for (const win of windows) {
    if (!win.answer) continue;
    const text = said.get(win);
    // Count words once over the joined text: live deltas can split a word in two.
    answers.push({ ...win.answer, words: text?.length ? words(joinTranscript(text)) : null });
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
/** Words arrive a little after they're said: a fragment this soon after Pause was said before it. */
const LATE_TRANSCRIPT_MS = 1500;

/**
 * What the user said in Lock in, every active stretch in order: a Lock in paused and
 * resumed is one Lock in. What's said while paused is left out; words split across
 * fragments stay whole within a stretch.
 */
export function lockInTranscript(log: LogEvent[]): string {
  const stretches: string[][] = [];
  let inLock = false;
  let current: string[] | null = null;
  let pausedAt: number | null = null;
  const open = () => {
    current = [];
    stretches.push(current);
  };
  for (const e of log) {
    if (e.type === "note" && typeof e.data?.round === "string") {
      const lock = e.data.round === "lockin";
      if (lock && !inLock) open();
      if (!lock) current = null;
      inLock = lock;
    } else if (e.type === "note" && e.data?.action === "pause") {
      pausedAt = e.t;
    } else if (e.type === "note" && e.data?.action === "resume") {
      pausedAt = null;
      if (inLock) open();
    } else if (e.type === "user_transcript" && inLock && current && typeof e.data?.text === "string") {
      if (pausedAt !== null && e.t - pausedAt > LATE_TRANSCRIPT_MS) continue;
      (current as string[]).push(e.data.text as string);
    }
  }
  return stretches
    .map((parts) => joinTranscript(parts))
    .filter(Boolean)
    .join(" ");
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
