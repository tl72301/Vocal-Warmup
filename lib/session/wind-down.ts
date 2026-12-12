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

/** They had the last word and nobody has answered for this long: the next round is the answer. */
export const UNANSWERED_SEC = 4;
/** Less speech than this is a cough or a word, not something owed an answer. */
const UNANSWERED_SPOKE_SEC = 1;

/**
 * The user had the last word (an answer, or more after the voice's wrap-up) and
 * the voice has said nothing back, although it has had that long since the
 * heads-up too. It was told to ask nothing new, so nothing more is coming: the
 * next round starts now instead of after the rest of this one in silence.
 */
export function leftUnanswered(s: WindDownState): boolean {
  if (s.userSpeaking || s.aiSpeaking || s.userLastAt === null) return false;
  if (s.aiEnd !== null && s.userLastAt <= s.aiEnd + 0.3) return false;
  const from = s.userFrom ?? null;
  if (from === null || s.userLastAt - from < UNANSWERED_SPOKE_SEC) return false;
  return s.now - s.userLastAt >= UNANSWERED_SEC && s.now - s.handoverAt >= UNANSWERED_SEC;
}

/**
 * Lock in, the last round, ends with the voice reflecting back what the user
 * said and telling them they're ready. After that there is nothing left to do,
 * and waiting out the round's planned time in silence undoes the moment. So
 * the closing line comes once that is done: the user has said their piece, the
 * voice's turn ended on "ready" (it is asked to finish with "You're ready.";
 * a prompt for the next point never ends that way, and a pause after one is
 * the user thinking), it asked nothing, and both have been quiet for a beat.
 */

/** Quiet after the voice's last words before the closing line. */
export const LOCKIN_QUIET_SEC = 2;
/** The user has said something, not just a word or a false start. */
export const LOCKIN_SPOKE_MIN_SEC = 4;
/**
 * After "You're ready.", the user may say a little more. The voice may answer it or, told to stop
 * there, say nothing; either way, once they have been quiet this long (and the voice for
 * LOCKIN_QUIET_SEC, with no question left open) there is nothing left to wait for.
 */
export const LOCKIN_AFTER_SEC = 4;
/**
 * They have said their piece, had the last word, and nobody has spoken for this long: whatever
 * the voice did or didn't say, nothing more is coming, and the rest of the round in silence
 * would undo the moment. Well past the voice's usual few seconds before it answers, and longer
 * than a pause to gather the next point.
 */
export const LOCKIN_STALL_SEC = 12;

/**
 * The voice's words since the user last spoke end on "ready" ("You're ready."),
 * and not on an invitation ("Say the next one when you're ready.").
 */
export function endsReady(text: string): boolean {
  const t = text.trim();
  if (!/\bready[\s.!…"”’']*$/i.test(t)) return false;
  const last = t.replace(/[\s.!…"”’']+$/, "").split(/[.!?…]\s/).pop() ?? "";
  return !/\b(when|whenever|if|once|until|as soon as)\b/i.test(last);
}

export interface LockInState extends Omit<WindDownState, "handoverAt"> {
  /** When the user first spoke in Lock in, or null. */
  userFirstAt: number | null;
  /** How long the user has spoken in Lock in, in all. */
  userSpokeSec: number;
  /** The voice's last turn ended on "ready" (endsReady). */
  aiSaidReady: boolean;
  /** A turn of the voice's has ended on "ready" since the user first spoke in this Lock in. */
  readySaid?: boolean;
}

/**
 * A turn of the voice ended on "ready": its words still end that way once it has been quiet
 * for LOCKIN_QUIET_SEC, and the turn began after the user first spoke. Its words arrive in
 * pieces, so a sentence can pass through "ready" on the way ("Are you ready for the second
 * one?"): only where the turn ends counts.
 */
export function readyTurnEnded(s: Pick<LockInState, "now" | "aiSpeaking" | "aiStart" | "aiEnd" | "aiSaidReady" | "userFirstAt">): boolean {
  if (!s.aiSaidReady || s.aiSpeaking || s.userFirstAt === null || s.aiStart === null || s.aiEnd === null) return false;
  return s.aiStart >= s.userFirstAt && s.aiEnd >= s.aiStart && s.now - s.aiEnd >= LOCKIN_QUIET_SEC;
}

export function lockInDone(s: LockInState): boolean {
  if (s.userFirstAt === null || s.userSpokeSec < LOCKIN_SPOKE_MIN_SEC) return false;
  if (s.aiSaidReady && exchangeDone({ ...s, handoverAt: s.userFirstAt })) return s.aiEnd !== null && s.now - s.aiEnd >= LOCKIN_QUIET_SEC;
  // Their piece is said and nobody has answered it for a long while.
  const lastWord = s.userLastAt !== null && (s.aiEnd === null || s.userLastAt > s.aiEnd + 0.3);
  if (lastWord && !s.userSpeaking && !s.aiSpeaking && s.now - s.userLastAt! >= LOCKIN_STALL_SEC) return true;
  // They said more after "You're ready.": once both are quiet and no question is left open, it's done.
  const saidReady = s.readySaid || (s.aiSaidReady && s.aiStart !== null && s.aiStart >= s.userFirstAt);
  if (!saidReady || s.userSpeaking || s.aiSpeaking || s.aiEnd === null || s.userLastAt === null) return false;
  if (s.aiAsked && s.aiEnd > s.userLastAt) return false;
  return s.now - s.aiEnd >= LOCKIN_QUIET_SEC && s.now - s.userLastAt >= LOCKIN_AFTER_SEC;
}
