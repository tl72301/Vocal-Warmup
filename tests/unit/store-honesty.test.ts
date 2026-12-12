import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * What the device's storage promises: a save that can't happen says so, a
 * score that doesn't exist is never "saved for later", and data deleted while a
 * request was out isn't written back when the answer arrives.
 */

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  vi.doUnmock("@/lib/store/db");
});

describe("saving a session", () => {
  it("without storage on this device, the save fails instead of quietly claiming success", async () => {
    // Node has no IndexedDB: the same as a browser that blocks it.
    const { saveSession } = await import("@/lib/store/db");
    await expect(saveSession({ id: "x" } as never)).rejects.toThrow(/storage/i);
  });
});

describe("a score saved for later", () => {
  it("only a session with a score can have one waiting", async () => {
    const { scoreHidden } = await import("@/lib/store/db");
    const now = 1_000_000;
    const ahead = { eventStartsAtMs: now + 60_000 };
    expect(scoreHidden({ ...ahead, scorecard: { warmup: 72 } }, true, now)).toBe(true);
    expect(scoreHidden({ ...ahead, scorecard: { warmup: null } }, true, now)).toBe(false);
  });
});

describe("Delete everything while a question bank is being written", () => {
  function memoryStorage() {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, String(v)), removeItem: (k: string) => void m.delete(k) };
  }

  it("the late bank is used for this session but not stored again on the device", async () => {
    vi.stubGlobal("localStorage", memoryStorage());
    vi.stubGlobal("sessionStorage", memoryStorage());
    const storeBank = vi.fn(async () => undefined);
    vi.doMock("@/lib/store/db", async (orig) => ({ ...(await orig<typeof import("@/lib/store/db")>()), getStoredBank: async () => null, storeBank }));
    const db = await import("@/lib/store/db");
    const { getBank } = await import("@/lib/plan/client");
    let answer!: (r: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((res) => (answer = res))));
    const bank = { source: "material", context: "Moving Friday's deadline.", opener: "Start that conversation with the team.", questions: [{ difficulty: "easy", text: "What can we still deliver by Friday?", followUps: [] }], keyPoints: [] };
    const p = getBank("quick", "The launch slips a week; the team needs to hear it from me first, with what we can still ship by Friday.");
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    await db.deleteAll();
    answer(new Response(JSON.stringify({ bank }), { status: 200 }));
    expect((await p).opener).toBe(bank.opener);
    expect(storeBank).not.toHaveBeenCalled();
  });

  it("without a deletion, the bank is kept for next time", async () => {
    vi.stubGlobal("localStorage", memoryStorage());
    vi.stubGlobal("sessionStorage", memoryStorage());
    const storeBank = vi.fn(async () => undefined);
    vi.doMock("@/lib/store/db", async (orig) => ({ ...(await orig<typeof import("@/lib/store/db")>()), getStoredBank: async () => null, storeBank }));
    const { getBank } = await import("@/lib/plan/client");
    const bank = { source: "material", context: "c", opener: "o", questions: [{ difficulty: "easy", text: "q?", followUps: [] }], keyPoints: [] };
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ bank }), { status: 200 })));
    await getBank("quick", "The launch slips a week; the team needs to hear it from me first, with what we can still ship by Friday.");
    expect(storeBank).toHaveBeenCalledTimes(1);
  });
});
