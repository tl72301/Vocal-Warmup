/**
 * Barge-in on this device (pure, so it can be tested without a browser).
 *
 * When the user talks over the voice for BARGE_IN_SEC, the voice's audio is
 * muted locally until it stops, or for BARGE_RELEASE_SEC if it keeps going
 * (it didn't take that as an interruption: an "mm-hm", a cough).
 *
 * Except while a cut-in the app asked for is landing: the user is still
 * finishing a word or two as the voice starts, and muting the voice then would
 * swallow the very cut-in the app asked for.
 */

/** Once the user has talked over the voice this long, silence it locally. */
export const BARGE_IN_SEC = 0.35;
/** The local mute after a barge-in lasts at most this long while the voice keeps talking. */
export const BARGE_RELEASE_SEC = 1.2;
/** After the app tells the voice to cut in, overlapping speech is the cut-in landing, not a barge-in, for this long. */
export const CUT_IN_HOLD_SEC = 8;

export interface BargeState {
  now: number;
  /** When the user started talking over the voice, or null. */
  bargeAt: number | null;
  userSpeaking: boolean;
  aiSpeaking: boolean;
  /** When the voice was last told to cut in (-Infinity if never). */
  cutInAt: number;
}

/** Whether it's time to decide (the overlap has lasted BARGE_IN_SEC). */
export const bargeDue = (s: Pick<BargeState, "now" | "bargeAt">): boolean => s.bargeAt !== null && s.now - s.bargeAt >= BARGE_IN_SEC;

/** Mute the voice locally now? Only once it's due, while both still talk, and not while a cut-in lands. */
export function shouldDuck(s: BargeState): boolean {
  return bargeDue(s) && s.userSpeaking && s.aiSpeaking && s.now - s.cutInAt > CUT_IN_HOLD_SEC;
}
