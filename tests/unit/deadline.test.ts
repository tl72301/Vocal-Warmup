import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { HOP_MS, MAX_AHEAD_MS, holdThenEnd, selfOrigin, signDeadline, verifyDeadline, type HoldDeps } from "@/lib/server/deadline";

/** A fake clock: sleeping moves it forward. */
function deps(over: Partial<HoldDeps> = {}) {
  let t = 1_000_000;
  const log: string[] = [];
  const d: HoldDeps = {
    now: () => t,
    sleep: async (ms) => {
      t += ms;
    },
    hangup: async (id) => {
      log.push(`hangup ${id} at +${t - 1_000_000}`);
    },
    passOn: async (id, deadline) => {
      log.push(`pass ${id} at +${t - 1_000_000} for +${deadline - 1_000_000}`);
      return "accepted";
    },
    ...over,
  };
  return { d, log, start: 1_000_000 };
}

describe("a voice session's server-side deadline", () => {
  it("ends the session at the deadline when that is within one hop", async () => {
    const { d, log, start } = deps();
    expect(await holdThenEnd("s1", start + 120_000, d)).toBe("ended");
    expect(log).toEqual(["hangup s1 at +120000"]);
  });

  it("hands a longer wait to a fresh invocation, which ends it on time", async () => {
    const { d, log, start } = deps();
    const deadline = start + 720_000;
    expect(await holdThenEnd("s1", deadline, d)).toBe("passed");
    expect(log).toEqual([`pass s1 at +${HOP_MS} for +720000`]);
    // The next invocations (same clock): pass again, then end.
    expect(await holdThenEnd("s1", deadline, d)).toBe("passed");
    expect(await holdThenEnd("s1", deadline, d)).toBe("ended");
    expect(log[log.length - 1]).toBe("hangup s1 at +720000");
  });

  it("ends the session early rather than leave it running when the hand-over fails", async () => {
    const { d, log, start } = deps({ passOn: async () => "failed" });
    expect(await holdThenEnd("s1", start + 720_000, d)).toBe("ended_early");
    expect(log).toHaveLength(1);
    // One hop, then three tries a second and a half apart.
    expect(log[0]).toBe("hangup s1 at +244500");
  });

  it("leaves the session open, rather than cut it short, on a deployment behind a login wall", async () => {
    // Only signed-in members of the owner's team can open sessions there.
    const { d, log, start } = deps({ passOn: async () => "protected" });
    expect(await holdThenEnd("s1", start + 720_000, d)).toBe("left_open");
    expect(log).toEqual([]);
  });

  it("a deadline already past ends at once", async () => {
    const { d, log, start } = deps();
    expect(await holdThenEnd("s1", start - 5, d)).toBe("ended");
    expect(log).toEqual(["hangup s1 at +0"]);
  });
});

describe("the hand-over's signature", () => {
  it("accepts only what the server signed", () => {
    const now = 5_000_000;
    const sig = signDeadline("sess_1", now + 60_000);
    expect(verifyDeadline("sess_1", now + 60_000, sig, now)).toBe(true);
    expect(verifyDeadline("sess_2", now + 60_000, sig, now)).toBe(false);
    expect(verifyDeadline("sess_1", now + 61_000, sig, now)).toBe(false);
    expect(verifyDeadline("sess_1", now + 60_000, "00", now)).toBe(false);
    expect(verifyDeadline("sess_1", now + 60_000, "not hex", now)).toBe(false);
  });

  it("refuses a deadline further away than any session lasts", () => {
    const now = 5_000_000;
    const far = now + MAX_AHEAD_MS + 1000;
    expect(verifyDeadline("sess_1", far, signDeadline("sess_1", far), now)).toBe(false);
  });
});

describe("where the server reaches itself", () => {
  it("stays on this machine unless told otherwise, whatever Host the client sent", () => {
    const req = new Request("http://evil.example:4444/api/live", { method: "POST" });
    expect(selfOrigin(req)).toBe("http://127.0.0.1:4444");
  });
});
