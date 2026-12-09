import { describe, expect, it } from "vitest";
import { Limiter, MemoryStore, budgets, limitMessage, visitorId } from "@/lib/server/limits";

describe("cost guards", () => {
  const T0 = Date.UTC(2026, 11, 3, 10, 0, 0);

  it("lets a visitor through up to their limit, then stops them until the window ends", async () => {
    let now = T0;
    const l = new Limiter(new MemoryStore(() => now), () => now);
    const b = { perVisitor: 3, windowSec: 3600 };
    for (let i = 0; i < 3; i++) expect((await l.hit("live", "a", b)).ok).toBe(true);
    const blocked = await l.hit("live", "a", b);
    expect(blocked).toMatchObject({ ok: false, scope: "visitor" });
    expect(blocked.retryAfterSec).toBe(3600);
    expect((await l.hit("live", "b", b)).ok).toBe(true);
    now += 3600_000;
    expect((await l.hit("live", "a", b)).ok).toBe(true);
  });

  it("stops everyone at the global limit, and a blocked visitor doesn't use it up", async () => {
    const now = T0;
    const l = new Limiter(new MemoryStore(() => now), () => now);
    const b = { perVisitor: 2, global: 5, windowSec: 86400 };
    // One visitor hammering: 2 allowed, the rest refused without touching the shared count.
    for (let i = 0; i < 10; i++) await l.hit("live", "greedy", b);
    expect((await l.hit("live", "v1", b)).ok).toBe(true);
    expect((await l.hit("live", "v2", b)).ok).toBe(true);
    expect((await l.hit("live", "v3", b)).ok).toBe(true);
    expect(await l.hit("live", "v4", b)).toMatchObject({ ok: false, scope: "global" });
  });

  it("keeps separate counts per route", async () => {
    const now = T0;
    const l = new Limiter(new MemoryStore(() => now), () => now);
    const b = { perVisitor: 1, windowSec: 3600 };
    expect((await l.hit("plan", "a", b)).ok).toBe(true);
    expect((await l.hit("check", "a", b)).ok).toBe(true);
    expect((await l.hit("plan", "a", b)).ok).toBe(false);
  });

  it("every route has a limit across all visitors, in the demo and outside it; the demo is tighter", () => {
    const demo = budgets(true);
    const own = budgets(false);
    for (const k of Object.keys(demo) as (keyof typeof demo)[]) {
      expect(demo[k].global).toBeGreaterThan(0);
      expect(own[k].global).toBeGreaterThan(0);
      expect(demo[k].windowSec).toBe(86400);
      expect(own[k].windowSec).toBe(3600);
    }
    expect(demo.live.perVisitor).toBeLessThan(own.live.perVisitor);
  });

  it("identifies a visitor by a keyed hash of the address and the day, never the address itself", () => {
    const req = (ip: string) => new Request("https://x.test/api/live", { headers: { "x-forwarded-for": `${ip}, 10.0.0.1` } });
    const day1 = Date.UTC(2026, 11, 1, 10);
    const a = visitorId(req("203.0.113.7"), "s1", day1);
    expect(a).toMatch(/^[0-9a-f]{20}$/);
    expect(a).not.toContain("203");
    expect(visitorId(req("203.0.113.7"), "s1", day1 + 3600_000)).toBe(a);
    expect(visitorId(req("203.0.113.8"), "s1", day1)).not.toBe(a);
    expect(visitorId(req("203.0.113.7"), "s2", day1)).not.toBe(a);
    // A new day, a new id: yesterday's can't be matched to today's.
    expect(visitorId(req("203.0.113.7"), "s1", day1 + 86400_000)).not.toBe(a);
  });

  it("prefers the platform's own address header over one a client can set", () => {
    const r = new Request("https://x.test/api/live", { headers: { "x-forwarded-for": "198.51.100.1", "x-vercel-forwarded-for": "203.0.113.7" } });
    const plain = new Request("https://x.test/api/live", { headers: { "x-forwarded-for": "203.0.113.7" } });
    expect(visitorId(r, "s", 0)).toBe(visitorId(plain, "s", 0));
  });

  it("says something friendly, and different, for each kind of limit", () => {
    expect(limitMessage({ ok: false, scope: "visitor" }, true)).toMatch(/today's limit/);
    expect(limitMessage({ ok: false, scope: "global" }, true)).toMatch(/busy day/);
    expect(limitMessage({ ok: false, scope: "visitor" }, false)).toMatch(/few minutes/);
  });
});
