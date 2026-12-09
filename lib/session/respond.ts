import { ClockMap, type ClockSample } from "@/lib/audio/clock";
import { isBackchannel, type Span } from "@/lib/scoring/backchannel";

/** The partner's words as counts, with when they arrived (session seconds). Never the words. */
export interface AiWords {
  t: number;
  words: number;
  q: boolean;
}

/** What the session knows when the turn tracker measures a response start. Audio times are on the audio clock. */
export interface ResponseContext {
  /** The measurement: the user's onset and how long after the AI sound it came (audio seconds). */
  onset: number;
  seconds: number;
  clock: readonly ClockSample[];
  /** The user's recent speech, and the start of the stretch still going, if any. */
  userSpeech: readonly Span[];
  speechOpen: number | null;
  /** An AI sound still going, and the last one that ended. */
  aiOpenAt: number | null;
  lastAiSound: Span | null;
  aiSaid: readonly AiWords[];
  /** Session time and audio time now. */
  monoNow: number;
  audioNow: number;
  /** Only in Game speed is a response checked for being an answer to a backchannel. */
  inGame: boolean;
}

export interface ResponseRead {
  /** Real seconds from the end of the AI sound to the user's onset. */
  seconds: number;
  /** The AI sound was an "mm-hm" (or a kind word) while they paused: carrying on isn't a new answer. */
  backchannel: boolean;
  /** When the voice turn they're answering began, in session time (to tell an opening cut short). */
  voiceFrom?: number;
}

/**
 * Reads a measured response start the way the live session acts on it: its
 * length in real time (the audio clock can run slow), whether it answers a
 * backchannel, and when the voice's turn began. Pure, so the live session and
 * the replay of an exported session (lib/check) make the same decision.
 */
export function readResponse(c: ResponseContext): ResponseRead {
  const clock = new ClockMap(c.clock);
  const real = (at: number) => (clock.size >= 2 ? clock.toWall(at) : at);
  const seconds = real(c.onset) - real(c.onset - c.seconds);
  // The AI sound they are responding to ended at (onset − seconds); it may not have been announced yet.
  const aiEnd = c.onset - c.seconds;
  const aiStart = c.aiOpenAt ?? (c.lastAiSound && Math.abs(c.lastAiSound.end - aiEnd) < 0.2 ? c.lastAiSound.start : null);
  let backchannel = false;
  if (aiStart !== null && c.inGame) {
    const span = { start: real(aiStart), end: real(aiEnd) };
    const speech = [...c.userSpeech, ...(c.speechOpen !== null && c.speechOpen < c.onset ? [{ start: c.speechOpen, end: c.onset }] : [])].map((s) => ({ start: real(s.start), end: real(s.end) }));
    const toMono = (at: number) => c.monoNow - (c.audioNow - at);
    const from = toMono(aiStart) - 1.2;
    const to = toMono(aiEnd) + 0.3;
    const heard = c.aiSaid.filter((x) => x.t >= from && x.t <= to);
    const said = c.aiSaid.length ? { words: heard.reduce((a, x) => a + x.words, 0), question: heard.some((x) => x.q) } : null;
    backchannel = isBackchannel(span, speech, said);
  }
  const voiceFrom = aiStart !== null ? c.monoNow - (real(c.audioNow) - real(aiStart)) : undefined;
  return { seconds, backchannel, voiceFrom };
}
