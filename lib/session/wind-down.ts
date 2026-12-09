/**
 * The end of a spoken round. Shortly before it, the voice is told to let the
 * user finish and wrap up (no new question). Once it has, sitting in silence
 * until the planned end only makes the moment awkward, so the next round
 * starts as soon as the last exchange is done.
 *
 * Done means: the voice spoke after the heads-up and had the last word, its
 * words asked nothing (an answer is still owed otherwise), and both have been
 * quiet for a moment, the user for a little longer (in case the voice's sound
 * was an "mm-hm" while they were thinking). A short reply to the voice's
 * wrap-up ("thanks!") still counts as the voice having had the last word: the
 * voice, told to ask nothing new, may well say nothing back. Pure: the
 * controller and the numbers-file checker share it.
 */

/** Quiet after the voice's last sound. */
export const DONE_QUIET_SEC = 1.5;
/** Quiet after the user's last speech. */
export const USER_DONE_SEC = 3;
/** The longest reply to the voice's wrap-up that still leaves the exchange done (as heard: the end of speech is announced a moment late). */
export const REPLY_MAX_SEC = 2.5;

export interface WindDownState {
  now: number;
  /** When the voice was told the round is ending. */
  handoverAt: number;
  userSpeaking: boolean;
  aiSpeaking: boolean;
  /** When the user last spoke, or null. */
  userLastAt: number | null;
  /**
   * When the user's speech since the voice's last sound began: the start of
   * their first speech after it, or of the run of speech that was going on as
   * it ended. Null if unknown (then a reply is never taken as short).
   */
  userFrom?: number | null;
  /** The voice's last sound, start and end, or null. */
  aiStart: number | null;
  aiEnd: number | null;
  /** The voice's words in that sound asked something. */
  aiAsked: boolean;
}

export function exchangeDone(s: WindDownState): boolean {
  if (s.userSpeaking || s.aiSpeaking || s.aiStart === null || s.aiEnd === null || s.aiEnd < s.aiStart) return false;
  // Its wrap-up came after the heads-up, and it asked nothing (an answer is owed otherwise).
  if (s.aiStart < s.handoverAt || s.aiAsked) return false;
  if (s.userLastAt !== null && s.userLastAt > s.aiEnd + 0.3) {
    // The user spoke after it. A short reply that began once it had finished ("thanks!") leaves the
    // exchange done; anything longer, or speech that ran on from before it, is owed a response.
    const from = s.userFrom ?? null;
    const reply = from !== null && from >= s.aiEnd - 0.2 && s.userLastAt - from <= REPLY_MAX_SEC;
    return reply && s.now - s.userLastAt >= USER_DONE_SEC;
  }
  return s.now - s.aiEnd >= DONE_QUIET_SEC && (s.userLastAt === null || s.now - s.userLastAt >= USER_DONE_SEC);
}
