import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadSetup, saveSetup } from "@/lib/plan/setup-store";

/** This visit's Home choices (sessionStorage): Back from the mic check keeps them. */

function memoryStorage() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
}

beforeEach(() => {
  vi.stubGlobal("sessionStorage", memoryStorage());
  vi.stubGlobal("localStorage", memoryStorage());
});
afterEach(() => vi.unstubAllGlobals());

describe("setup draft", () => {
  it("keeps the chosen length (a 15-minute warm-up stays 15 after Back)", () => {
    saveSetup({ mode: "exam", drafts: {}, presentationTargetSec: 60, eventAt: null, lengthMin: 15 });
    expect(loadSetup()?.lengthMin).toBe(15);
  });
  it("ignores a length that isn't offered", () => {
    sessionStorage.setItem("on-deck:setup:visit", JSON.stringify({ mode: "exam", drafts: {}, presentationTargetSec: 60, lengthMin: 7 }));
    expect(loadSetup()?.lengthMin).toBeUndefined();
  });
});
