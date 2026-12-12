import { describe, expect, it } from "vitest";
import { DONE_QUIET_SEC, endsReady, exchangeDone, leftUnanswered, LOCKIN_STALL_SEC, UNANSWERED_SEC, LOCKIN_AFTER_SEC, LOCKIN_QUIET_SEC, LOCKIN_SPOKE_MIN_SEC, lockInDone, readyTurnEnded, REPLY_MAX_SEC, type LockInState, type WindDownState, USER_DONE_SEC } from "@/lib/session/wind-down";

// A real round's end (seconds): heads-up at 94, the user finished at 98.2, the voice said one word 98.8–99.8.
const base: WindDownState = { now: 102, handoverAt: 94, userSpeaking: false, aiSpeaking: false, userLastAt: 98.2, aiStart: 98.8, aiEnd: 99.8, aiAsked: false };

describe("a last word nobody answered", () => {
  // The voice wrapped up 251.1–252.6; they said more, 253.7–258.3, and the voice (told to ask nothing new) stayed quiet.
  const said: WindDownState = { now: 258.3 + UNANSWERED_SEC, handoverAt: 250.7, userSpeaking: false, aiSpeaking: false, userFrom: 253.7, userLastAt: 258.3, aiStart: 251.1, aiEnd: 252.6, aiAsked: false };

  it("starts the next round after a few seconds of quiet instead of waiting out the round", () => {
    expect(exchangeDone(said)).toBe(false);
    expect(leftUnanswered(said)).toBe(true);
    expect(leftUnanswered({ ...said, now: 258.3 + UNANSWERED_SEC - 0.1 })).toBe(false);
  });

  it("also when the voice never answered what they said before the heads-up, or after its own question", () => {
    // They finished half a second before the heads-up: the voice gets as long from the heads-up, too.
    const before = { ...said, aiStart: 240, aiEnd: 244, userFrom: 245, userLastAt: 250.2 };
    expect(leftUnanswered({ ...before, now: 250.2 + UNANSWERED_SEC })).toBe(false);
    expect(leftUnanswered({ ...before, now: 250.7 + UNANSWERED_SEC })).toBe(true);
    expect(leftUnanswered({ ...said, aiAsked: true })).toBe(true);
    expect(leftUnanswered({ ...said, aiStart: null, aiEnd: null })).toBe(true);
  });

  it("not while anyone is talking, and not when the voice had the last word", () => {
    expect(leftUnanswered({ ...said, userSpeaking: true })).toBe(false);
    expect(leftUnanswered({ ...said, aiSpeaking: true })).toBe(false);
    expect(leftUnanswered({ ...said, aiStart: 259, aiEnd: 260.5, now: 270 })).toBe(false);
  });

  it("not after a cough or a word: that is no answer", () => {
    expect(leftUnanswered({ ...said, userFrom: 257.9, userLastAt: 258.3 })).toBe(false);
    expect(leftUnanswered({ ...said, userFrom: null })).toBe(false);
  });
});

describe("the end of a spoken round", () => {
  it("is done once the voice has wrapped up and both are quiet", () => {
    expect(exchangeDone(base)).toBe(true);
    expect(exchangeDone({ ...base, now: 99.8 + DONE_QUIET_SEC - 0.1 })).toBe(false);
    expect(exchangeDone({ ...base, aiEnd: 99, now: 98.2 + USER_DONE_SEC - 0.1 })).toBe(false);
  });

  it("is not done while anyone is talking", () => {
    expect(exchangeDone({ ...base, userSpeaking: true })).toBe(false);
    expect(exchangeDone({ ...base, aiSpeaking: true })).toBe(false);
  });

  it("is not done when the voice last spoke before the heads-up (a question they may be thinking about)", () => {
    expect(exchangeDone({ ...base, aiStart: 92, aiEnd: 95, userLastAt: 90 })).toBe(false);
  });

  it("is not done when the user spoke after the voice, or the voice asked something", () => {
    expect(exchangeDone({ ...base, userLastAt: 100.5, now: 104 })).toBe(false);
    expect(exchangeDone({ ...base, aiAsked: true })).toBe(false);
  });

  it("is done after a short reply to the wrap-up ('thanks!') and a quiet moment: the voice may say nothing back", () => {
    const thanks = { ...base, userFrom: 100.2, userLastAt: 101.4 };
    expect(exchangeDone({ ...thanks, now: 101.4 + USER_DONE_SEC })).toBe(true);
    expect(exchangeDone({ ...thanks, now: 101.4 + USER_DONE_SEC - 0.1 })).toBe(false);
    // Not after a question, and not while they're still talking.
    expect(exchangeDone({ ...thanks, now: 106, aiAsked: true })).toBe(false);
    expect(exchangeDone({ ...thanks, now: 106, userSpeaking: true })).toBe(false);
  });

  it("is not done after a longer reply, or speech that ran on from before the voice's sound (an 'mm-hm' mid-answer)", () => {
    expect(exchangeDone({ ...base, userFrom: 100.2, userLastAt: 100.2 + REPLY_MAX_SEC + 0.5, now: 110 })).toBe(false);
    expect(exchangeDone({ ...base, userFrom: 97, userLastAt: 100.5, now: 110 })).toBe(false);
    // Unknown start: never taken as short.
    expect(exchangeDone({ ...base, userFrom: null, userLastAt: 100.5, now: 110 })).toBe(false);
  });

  it("is done when the user's last words overlapped the voice's wrap-up", () => {
    expect(exchangeDone({ ...base, userLastAt: 99.6, now: 102.7 })).toBe(true);
  });
});

// Lock in as real sessions ran it: the user said their point 9–21 s in, the voice reflected it back 22–31 s and said they're ready.
const lock: LockInState = { now: 34, userFirstAt: 9, userSpokeSec: 10, userSpeaking: false, aiSpeaking: false, userLastAt: 21, userFrom: 9, aiStart: 22, aiEnd: 31, aiAsked: false, aiSaidReady: true };

describe("the end of Lock in", () => {
  it("is done a beat after the voice reflects back what they said", () => {
    expect(lockInDone(lock)).toBe(true);
    expect(lockInDone({ ...lock, now: 31 + LOCKIN_QUIET_SEC - 0.1 })).toBe(false);
  });

  it("is not done after an mm-hm, or a prompt for the next point, while they think", () => {
    expect(lockInDone({ ...lock, aiStart: 22, aiEnd: 22.6, aiSaidReady: false, now: 26 })).toBe(false);
    // A real session: "Good. Now say the last one." (7 words, no question mark); the user went on 2.7 s later.
    expect(lockInDone({ ...lock, aiStart: 22, aiEnd: 24, aiSaidReady: false, now: 40 })).toBe(false);
  });

  it("knows a turn that ends on ready from one that only mentions it", () => {
    expect(endsReady("You said the deadline moves a week. You're ready.")).toBe(true);
    expect(endsReady("That's clear and calm, and I think you're ready!")).toBe(true);
    expect(endsReady("You’re ready…")).toBe(true);
    expect(endsReady("When you're ready, say the next one.")).toBe(false);
    expect(endsReady("Good. Now say the last one, when you're ready.")).toBe(false);
    expect(endsReady("Take a breath and go on once you're ready")).toBe(false);
    expect(endsReady("Ready? Say your first point.")).toBe(false);
    expect(endsReady("Already sounding good. Next one.")).toBe(false);
  });

  it("is not done before they've said anything, or after only a word", () => {
    expect(lockInDone({ ...lock, userFirstAt: null, userLastAt: null, userFrom: null })).toBe(false);
    expect(lockInDone({ ...lock, userSpokeSec: LOCKIN_SPOKE_MIN_SEC - 0.5 })).toBe(false);
  });

  it("is not done when the voice's last words were its own ask, or a question", () => {
    // The voice asked for their points (before they first spoke) and they haven't answered yet.
    expect(lockInDone({ ...lock, userFirstAt: 9, aiStart: 2, aiEnd: 7, userLastAt: null, userSpokeSec: 0 })).toBe(false);
    expect(lockInDone({ ...lock, aiAsked: true })).toBe(false);
  });

  it("waits while anyone is talking, and for a reply that runs on", () => {
    expect(lockInDone({ ...lock, userSpeaking: true })).toBe(false);
    expect(lockInDone({ ...lock, aiSpeaking: true })).toBe(false);
    // A second point after the reflection: the voice gets the chance to answer it.
    expect(lockInDone({ ...lock, userLastAt: 38, userFrom: 32, now: 38 + LOCKIN_AFTER_SEC - 0.1 })).toBe(false);
  });

  it("after a second point the voice doesn't answer, it's done once they've been quiet a few seconds", () => {
    // The robot's short run: reflection ending "You're ready.", one more point, then 17 s of silence to the planned end.
    const more = { ...lock, userLastAt: 38, userFrom: 32, aiSaidReady: true, readySaid: true };
    expect(lockInDone({ ...more, now: 38 + LOCKIN_AFTER_SEC })).toBe(true);
    // Its last turn may have been an "mm-hm" since: "ready" was said, and nothing is left open.
    expect(lockInDone({ ...more, aiSaidReady: false, aiStart: 36, aiEnd: 36.4, now: 38 + LOCKIN_AFTER_SEC })).toBe(true);
    // It answered with a question: that answer is still owed.
    expect(lockInDone({ ...more, aiSaidReady: false, aiStart: 39, aiEnd: 41, aiAsked: true, now: 50 })).toBe(false);
    // It answered without one, and both are quiet: done.
    expect(lockInDone({ ...more, aiSaidReady: false, aiStart: 39, aiEnd: 41, now: 38 + LOCKIN_AFTER_SEC + 0.5 })).toBe(false);
    expect(lockInDone({ ...more, aiSaidReady: false, aiStart: 39, aiEnd: 41, now: 41 + LOCKIN_QUIET_SEC })).toBe(true);
  });

  it("their piece said and nobody has spoken for a long while: it's done, whatever the voice last said", () => {
    // The voice asked for their point and never answered it: no reflection, no "ready".
    const unanswered: LockInState = { ...lock, aiStart: 2, aiEnd: 8, aiAsked: true, aiSaidReady: false, userLastAt: 21, now: 21 + LOCKIN_STALL_SEC };
    expect(lockInDone(unanswered)).toBe(true);
    expect(lockInDone({ ...unanswered, now: 21 + LOCKIN_STALL_SEC - 0.1 })).toBe(false);
    expect(lockInDone({ ...unanswered, userSpeaking: true })).toBe(false);
    expect(lockInDone({ ...unanswered, aiSpeaking: true })).toBe(false);
    // Only a word from them so far: they are still to say it.
    expect(lockInDone({ ...unanswered, userSpokeSec: 1 })).toBe(false);
    // The voice had the last word (a prompt for the next point): they may be thinking.
    expect(lockInDone({ ...unanswered, aiStart: 22, aiEnd: 24, aiAsked: false, now: 40 })).toBe(false);
  });

  it("a \"ready\" from before they first spoke doesn't count", () => {
    // Its ask ended on "ready" by mistake, then they said their points and paused to think.
    const early = { ...lock, aiStart: 2, aiEnd: 7, aiSaidReady: true, readySaid: false, userLastAt: 21, now: 30 };
    expect(lockInDone(early)).toBe(false);
  });

  it("is done after a short thanks to the reflection", () => {
    expect(lockInDone({ ...lock, userLastAt: 32.5, userFrom: 31.5, now: 32.5 + USER_DONE_SEC })).toBe(true);
  });

  it("a turn has ended on \"ready\" only once the voice has been quiet a while with those as its last words", () => {
    const base = { aiSpeaking: false, aiStart: 22, aiEnd: 31, aiSaidReady: true, userFirstAt: 9 };
    expect(readyTurnEnded({ ...base, now: 32 })).toBe(false);
    expect(readyTurnEnded({ ...base, now: 31 + LOCKIN_QUIET_SEC })).toBe(true);
    // Still talking, or its words went on past "ready" ("Are you ready for the second one?").
    expect(readyTurnEnded({ ...base, now: 40, aiSpeaking: true })).toBe(false);
    expect(readyTurnEnded({ ...base, now: 40, aiSaidReady: false })).toBe(false);
    // A "ready" from before they first spoke doesn't count.
    expect(readyTurnEnded({ ...base, now: 40, aiStart: 4, aiEnd: 8 })).toBe(false);
    expect(readyTurnEnded({ ...base, now: 40, userFirstAt: null })).toBe(false);
  });
});
