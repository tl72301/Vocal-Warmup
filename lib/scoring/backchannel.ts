/**
 * Backchannels (seen in real-voice tests). GPT-Live says "mm-hm",
 * "yeah", "right" while the user pauses mid-answer. Each is AI audio, so the
 * user carrying on afterwards looked like a new answer: one opening became a
 * dozen short "answers", Game speed moved through questions the voice never
 * asked, and pace and the opener were measured on fragments.
 *
 * A backchannel doesn't end the user's turn or start a new answer. Pure;
 * used by scoring (from the log) and live (Game speed).
 */

/** An AI sound this long is a turn, whatever it says. */
export const BACKCHANNEL_MAX_SEC = 1.2;
/** Without the voice's own words to go by, only a sound shorter than this can be a backchannel. */
export const BLIND_BACKCHANNEL_MAX_SEC = 0.7;
/** The user counts as mid-answer if they spoke this recently before the AI sound began. */
export const MID_ANSWER_SEC = 1.5;

export interface Span {
  start: number;
  end: number;
}

/** What the voice's own transcript shows for one of its sounds: how many words, and whether it asked something. */
export interface AiSaid {
  words: number;
  question: boolean;
}

/**
 * Whether an AI sound is a prompt the user then answers, or just an
 * acknowledgement. Length alone can't tell "mm-hm" from "Why that?" (short
 * follow-ups were lost that way), so when the voice's transcript is
 * known, a short sound is a prompt only if it asks something or says four
 * words or more. Without a transcript, only a very short sound while the user
 * is mid-answer is a backchannel. Times in real seconds.
 */
export function isPrompt(ai: Span, userSpeech: readonly Span[], said: AiSaid | null = null): boolean {
  const dur = ai.end - ai.start;
  if (dur >= BACKCHANNEL_MAX_SEC) return true;
  if (said && said.words > 0) return said.question || said.words >= 4;
  const mid = userSpeech.some((s) => s.start < ai.start && s.end > ai.start - MID_ANSWER_SEC);
  return !(mid && dur < BLIND_BACKCHANNEL_MAX_SEC);
}

export function isBackchannel(ai: Span, userSpeech: readonly Span[], said: AiSaid | null = null): boolean {
  return !isPrompt(ai, userSpeech, said);
}

/**
 * Transcript pieces as one text. GPT-Live sends small deltas that carry their
 * own spacing (and can split a word), so they are joined as they come;
 * turn-level transcripts (budget mode) are joined with spaces.
 */
export function joinTranscript(parts: readonly string[]): string {
  if (!parts.length) return "";
  const deltas = parts.some((p) => /^\s/.test(p));
  return (deltas ? parts.join("") : parts.join(" ")).replace(/\s+/g, " ").trim();
}
