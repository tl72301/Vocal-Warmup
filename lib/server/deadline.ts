import "server-only";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { setting } from "@/lib/setting";

/**
 * Every voice session gets a deadline, and the server ends it then, in every
 * mode (without it, outside the demo nothing on the server ended a session,
 * so an open tab or a script could keep one billing).
 *
 * A serverless function can't wait as long as a session lasts, so the wait is
 * passed along: this invocation holds for a while, then hands the rest to a
 * fresh one through POST /api/live/end with a signed note of which session and
 * when. No database needed. The signature stops anyone else from asking the
 * server to end (or to hold) a session.
 */

/** How long one invocation waits before handing over (routes allow 300 s). VOCAL_WARMUP_HOP_SEC shortens it for tests. */
const hopSec = Number(setting("HOP_SEC"));
export const HOP_MS = (Number.isFinite(hopSec) && hopSec >= 5 && hopSec <= 240 ? hopSec : 240) * 1000;
/** No deadline may be further away than this, whatever is asked. */
export const MAX_AHEAD_MS = 30 * 60_000;

function secret(): Buffer {
  return createHash("sha256").update(`vocal-warmup-end|${process.env.OPENAI_API_KEY ?? ""}`).digest();
}

export function signDeadline(id: string, deadlineMs: number): string {
  return createHmac("sha256", secret()).update(`${id}.${deadlineMs}`).digest("hex");
}

export function verifyDeadline(id: string, deadlineMs: number, sig: string, now = Date.now()): boolean {
  if (!id || id.length > 200 || !Number.isFinite(deadlineMs) || deadlineMs - now > MAX_AHEAD_MS) return false;
  const want = Buffer.from(signDeadline(id, deadlineMs), "hex");
  let got: Buffer;
  try {
    got = Buffer.from(sig, "hex");
  } catch {
    return false;
  }
  return got.length === want.length && timingSafeEqual(got, want);
}

export interface HoldDeps {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  /** End the session at OpenAI. */
  hangup: (id: string) => Promise<void>;
  /**
   * Hand the rest of the wait to a fresh invocation. "accepted": it took it.
   * "protected": the platform's own login wall refused the call, which means
   * the public can't reach this deployment either. "failed": anything else.
   */
  passOn: (id: string, deadlineMs: number) => Promise<"accepted" | "protected" | "failed">;
}

/**
 * Wait until the deadline (or one hop, whichever is sooner), then end the
 * session or pass the wait on. If the hand-over can't be made, the session is
 * ended there and then: a session cut short beats one left running.
 *
 * One exception: a deployment behind the platform's login wall (a Vercel
 * preview, or a project with protection on) refuses the server's call to
 * itself. Only signed-in members of the owner's team can open sessions there,
 * so the session is left to the browser's own caps instead of being cut at
 * the first hop (which would break every warm-up the owner tests).
 */
export async function holdThenEnd(id: string, deadlineMs: number, d: HoldDeps): Promise<"ended" | "passed" | "ended_early" | "left_open"> {
  const left = deadlineMs - d.now();
  if (left <= HOP_MS) {
    if (left > 0) await d.sleep(left);
    await d.hangup(id);
    return "ended";
  }
  await d.sleep(HOP_MS);
  for (let attempt = 0; attempt < 3; attempt++) {
    const how = await d.passOn(id, deadlineMs);
    if (how === "accepted") return "passed";
    if (how === "protected") return "left_open";
    await d.sleep(1500);
  }
  await d.hangup(id);
  return "ended_early";
}

/**
 * Where the server reaches itself. On Vercel the request's own origin is right
 * (the platform routes by host, so it can't be forged, and it is the address
 * the public uses). Anywhere else the Host header is whatever the client sent,
 * so the call stays on this machine unless VOCAL_WARMUP_BASE_URL says otherwise.
 */
export function selfOrigin(req: Request): string {
  const base = setting("BASE_URL")?.replace(/\/$/, "");
  if (base) return base;
  const u = new URL(req.url);
  if (process.env.VERCEL) return u.origin;
  return `http://127.0.0.1:${u.port || process.env.PORT || 3000}`;
}

/** The real thing: OpenAI's hangup endpoint, and our own /api/live/end for the hand-over. */
export function liveHoldDeps(origin: string, key: string): HoldDeps {
  return {
    now: Date.now,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    hangup: async (id) => {
      // POST /v1/live/sessions/{id}/hangup ends a WebRTC session too (verified: 200, then 404 on a repeat).
      const r = await fetch(`https://api.openai.com/v1/live/sessions/${encodeURIComponent(id)}/hangup`, { method: "POST", headers: { Authorization: `Bearer ${key}` } }).catch(() => null);
      // 404 means it had already ended. Anything else is worth a line in the log (status only).
      if (!r || (!r.ok && r.status !== 404)) console.error("live hangup failed", r?.status ?? "network");
    },
    passOn: async (id, deadlineMs) => {
      const headers: Record<string, string> = { "Content-Type": "application/json", Origin: origin };
      // A protected preview deployment lets its own automation through with this header, when configured.
      const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
      if (bypass) headers["x-vercel-protection-bypass"] = bypass;
      const r = await fetch(`${origin}/api/live/end`, { method: "POST", redirect: "manual", headers, body: JSON.stringify({ id, deadline: deadlineMs, sig: signDeadline(id, deadlineMs) }) }).catch(() => null);
      if (r?.status === 202) return "accepted";
      // Vercel's login wall answers its own deployment's requests with a redirect or 401 and its SSO cookie.
      const wall = !!process.env.VERCEL && !!r && [301, 302, 303, 307, 308, 401].includes(r.status) && /_vercel_sso|vercel\.com\/sso/i.test(`${r.headers.get("set-cookie") ?? ""} ${r.headers.get("location") ?? ""}`);
      return wall ? "protected" : "failed";
    },
  };
}
