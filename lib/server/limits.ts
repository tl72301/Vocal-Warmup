import "server-only";
import { createHash, createHmac } from "node:crypto";
import { json } from "@/lib/voice/server";
import { setting } from "@/lib/setting";

/**
 * Cost guards for every route that spends money.
 *
 * - Always: an hourly limit per visitor and across all visitors, and a
 *   deadline after which the server ends each voice session itself.
 * - Hosted demo (VOCAL_WARMUP_DEMO=1): five-minute warm-ups only, small daily
 *   limits per visitor, and a daily limit across all visitors.
 * - The voice lab and the Realtime comparison voice are open-ended, so they
 *   are off in production unless VOCAL_WARMUP_LAB=1.
 *
 * Counters live in memory by default. On serverless hosts memory is per
 * instance, so set KV_REST_API_URL and KV_REST_API_TOKEN (Vercel KV / Upstash
 * Redis REST) to share them. Either way the last line of defence is a monthly
 * budget on the API key itself.
 *
 * Visitors are counted by a keyed hash of their address and the date; the
 * address itself is never stored, and nothing about what they say is.
 */

export const DEMO = setting("DEMO") === "1";
const clamp = (v: number, lo: number, hi: number, fallback: number) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback);
/** Demo: the server ends each voice session after this long (a five-minute warm-up needs about 165 s per session). */
export const DEMO_SESSION_SEC = clamp(Number(setting("DEMO_SESSION_SEC") ?? 240), 30, 900, 240);
/**
 * Everywhere else: the longest one voice connection may last. The voice steps
 * out for the Speed round, so the longest spoken stretch of a 15-minute
 * warm-up is under ten minutes.
 */
export const SESSION_SEC = clamp(Number(setting("SESSION_SEC") ?? 720), 60, 1500, 720);
/** The open-ended voice lab gets five minutes a connection. */
export const LAB_SESSION_SEC = 300;
/** The voice lab and the Realtime comparison voice: on in development, off in production unless asked for, never in the demo. */
export const LAB = !DEMO && (process.env.NODE_ENV !== "production" || setting("LAB") === "1");

export type Bucket = "live" | "plan" | "check" | "transcribe" | "turn" | "speak";

export interface Budget {
  perVisitor: number;
  /** Across all visitors. */
  global?: number;
  windowSec: number;
}

const HOUR = 3600;
const DAY = 86400;
const env = (name: string, fallback: number) => {
  const v = Number(setting(name));
  return Number.isFinite(v) && v > 0 ? v : fallback;
};

export function budgets(demo: boolean): Record<Bucket, Budget> {
  if (!demo) {
    return {
      // A warm-up opens two or three voice connections; ten an hour is three or four warm-ups.
      live: { perVisitor: 10, global: env("LIVE_PER_HOUR", 60), windowSec: HOUR },
      plan: { perVisitor: 20, global: 200, windowSec: HOUR },
      check: { perVisitor: 240, global: 2400, windowSec: HOUR },
      transcribe: { perVisitor: 120, global: 1200, windowSec: HOUR },
      turn: { perVisitor: 240, global: 2400, windowSec: HOUR },
      speak: { perVisitor: 240, global: 2400, windowSec: HOUR },
    };
  }
  // A Quick warm-up opens two voice sessions (the voice steps out for the Speed round): 6 is three warm-ups a day.
  return {
    live: { perVisitor: env("DEMO_LIVE_PER_VISITOR", 6), global: env("DEMO_LIVE_PER_DAY", 50), windowSec: DAY },
    plan: { perVisitor: 6, global: 80, windowSec: DAY },
    check: { perVisitor: 80, global: 1000, windowSec: DAY },
    transcribe: { perVisitor: 60, global: 800, windowSec: DAY },
    turn: { perVisitor: 200, global: 3000, windowSec: DAY },
    speak: { perVisitor: 200, global: 3000, windowSec: DAY },
  };
}

export interface CounterStore {
  /** Add one to `key` (creating it with a lifetime of `ttlSec`) and return the new count. */
  incr(key: string, ttlSec: number): Promise<number>;
}

export class MemoryStore implements CounterStore {
  private m = new Map<string, { n: number; exp: number }>();
  constructor(private readonly now: () => number = Date.now) {}
  async incr(key: string, ttlSec: number): Promise<number> {
    const t = this.now();
    if (this.m.size > 5000) for (const [k, v] of this.m) if (v.exp <= t) this.m.delete(k);
    const cur = this.m.get(key);
    if (!cur || cur.exp <= t) {
      this.m.set(key, { n: 1, exp: t + ttlSec * 1000 });
      return 1;
    }
    cur.n++;
    return cur.n;
  }
}

/** Vercel KV / Upstash Redis over REST: one shared counter for every instance. */
export class KvStore implements CounterStore {
  constructor(
    private readonly url: string,
    private readonly token: string,
    private readonly fallback: CounterStore,
  ) {}
  async incr(key: string, ttlSec: number): Promise<number> {
    try {
      const r = await fetch(`${this.url.replace(/\/$/, "")}/pipeline`, {
        method: "POST",
        headers: { Authorization: `Bearer ${this.token}`, "Content-Type": "application/json" },
        body: JSON.stringify([
          ["INCR", key],
          ["EXPIRE", key, ttlSec, "NX"],
        ]),
      });
      const j = (await r.json()) as { result?: number }[];
      const n = j?.[0]?.result;
      if (!r.ok || typeof n !== "number") throw new Error("kv");
      return n;
    } catch {
      // If the shared store is down, keep counting on this instance rather than stop guarding.
      return this.fallback.incr(key, ttlSec);
    }
  }
}

export interface Verdict {
  ok: boolean;
  scope?: "visitor" | "global";
  retryAfterSec?: number;
}

export class Limiter {
  constructor(
    private readonly store: CounterStore,
    private readonly now: () => number = Date.now,
  ) {}

  async hit(bucket: Bucket, visitor: string, b: Budget): Promise<Verdict> {
    const t = this.now() / 1000;
    const window = Math.floor(t / b.windowSec);
    const retryAfterSec = Math.max(1, Math.ceil((window + 1) * b.windowSec - t));
    const ttl = b.windowSec + 60;
    // The visitor's own count first, so a blocked visitor doesn't use up the shared allowance.
    if ((await this.store.incr(`od:${bucket}:${window}:v:${visitor}`, ttl)) > b.perVisitor) return { ok: false, scope: "visitor", retryAfterSec };
    if (b.global !== undefined && (await this.store.incr(`od:${bucket}:${window}:all`, ttl)) > b.global) return { ok: false, scope: "global", retryAfterSec };
    return { ok: true };
  }
}

/** The hash key: VOCAL_WARMUP_SALT, or one derived from the API key, so it is never a public constant. */
const defaultSalt = () => setting("SALT") ?? createHash("sha256").update(`vocal-warmup-visitor|${process.env.OPENAI_API_KEY ?? ""}`).digest("hex");

/**
 * An anonymous id for the visitor, for one day: a keyed hash of their address
 * and the date. The platform's own address headers come first (on Vercel they
 * can't be set by the client).
 */
export function visitorId(req: Request, salt = defaultSalt(), now = Date.now()): string {
  const h = req.headers;
  const ip = h.get("x-vercel-forwarded-for")?.split(",")[0].trim() || h.get("x-real-ip") || (h.get("x-forwarded-for") ?? "").split(",")[0].trim() || "local";
  const day = new Date(now).toISOString().slice(0, 10);
  return createHmac("sha256", salt).update(`${day}|${ip}`).digest("hex").slice(0, 20);
}

const memory = new MemoryStore();
const kvUrl = process.env.KV_REST_API_URL ?? process.env.UPSTASH_REDIS_REST_URL;
const kvToken = process.env.KV_REST_API_TOKEN ?? process.env.UPSTASH_REDIS_REST_TOKEN;
const limiter = new Limiter(kvUrl && kvToken ? new KvStore(kvUrl, kvToken, memory) : memory);
export const sharedCounters = !!(kvUrl && kvToken);

export function limitMessage(v: Verdict, demo: boolean): string {
  if (!demo) return v.scope === "global" ? "Vocal Warmup is busy right now. Try again in a little while." : "Too many requests just now. Give it a few minutes.";
  return v.scope === "global"
    ? "The demo has had a busy day and is resting until tomorrow. You can run Vocal Warmup yourself in the meantime."
    : "That's today's limit for the demo. Come back tomorrow, or run Vocal Warmup yourself.";
}

/** Call at the top of a paid route. Returns a 429 response to send, or null to carry on. */
export async function guard(req: Request, bucket: Bucket): Promise<Response | null> {
  const v = await limiter.hit(bucket, visitorId(req), budgets(DEMO)[bucket]);
  if (v.ok) return null;
  const res = json({ error: limitMessage(v, DEMO), retryAfterSec: v.retryAfterSec, code: "rate_limited" }, 429);
  res.headers.set("Retry-After", String(v.retryAfterSec));
  return res;
}
