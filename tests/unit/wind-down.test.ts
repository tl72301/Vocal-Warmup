import { describe, expect, it } from "vitest";
import { DONE_QUIET_SEC, REPLY_MAX_SEC, USER_DONE_SEC, exchangeDone, type WindDownState } from "@/lib/session/wind-down";

// A real round's end (seconds): heads-up at 94, the user finished at 98.2, the voice said one word 98.8–99.8.
const base: WindDownState = { now: 102, handoverAt: 94, userSpeaking: false, aiSpeaking: false, userLastAt: 98.2, aiStart: 98.8, aiEnd: 99.8, aiAsked: false };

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
