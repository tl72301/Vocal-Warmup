import { describe, expect, it } from "vitest";
import { BARGE_IN_SEC, CUT_IN_HOLD_SEC, shouldDuck } from "@/lib/session/barge";

describe("barge-in on this device", () => {
  const base = { now: 10.5, bargeAt: 10, userSpeaking: true, aiSpeaking: true, cutInAt: -Infinity };

  it("mutes the voice once the user has talked over it for long enough", () => {
    expect(shouldDuck(base)).toBe(true);
    expect(shouldDuck({ ...base, now: 10 + BARGE_IN_SEC - 0.05 })).toBe(false);
    expect(shouldDuck({ ...base, userSpeaking: false })).toBe(false);
    expect(shouldDuck({ ...base, aiSpeaking: false })).toBe(false);
    expect(shouldDuck({ ...base, bargeAt: null })).toBe(false);
  });

  it("doesn't mute a cut-in the app asked for while it lands", () => {
    // Told to cut in at 9 s; the user restarts a word over it just after 10 s.
    expect(shouldDuck({ ...base, cutInAt: 9 })).toBe(false);
    // Long after the cut-in, a barge-in is a barge-in again.
    expect(shouldDuck({ ...base, cutInAt: base.now - CUT_IN_HOLD_SEC - 0.1 })).toBe(true);
  });
});
