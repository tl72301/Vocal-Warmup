import "server-only";
import type { LiveModel } from "./session-config";
import { upstreamError } from "./server";

export interface LiveCreated {
  ok: true;
  model: LiveModel;
  sessionId: string;
  sdp: string;
  /** The models tried before this one, and why each was passed over. */
  passed: { model: LiveModel; status: number; code?: string }[];
}
export interface LiveRefused {
  ok: false;
  status: number;
  error: string;
  code?: string;
}

/**
 * Whether the next model is worth trying after this refusal: the model isn't there or can't take
 * the session (unknown model, no capacity, its own concurrency limit, a server error). A request
 * the API found wrong in itself (a bad offer, a bad setting) would fail the same way on any model.
 */
export function modelUnavailable(status: number, code?: string): boolean {
  if (status === 404 || status === 429 || status >= 500) return true;
  return /model/i.test(code ?? "");
}

/**
 * Starts a GPT-Live WebRTC session (POST /v1/live/sessions), trying each model in turn. Every
 * model gets its own copy of the same settings; the offer is the browser's, unchanged.
 */
export async function createLiveSession(
  key: string,
  sdp: string,
  sessionFor: (model: LiveModel) => Record<string, unknown>,
  models: LiveModel[],
  fetchImpl: typeof fetch = fetch,
): Promise<LiveCreated | LiveRefused> {
  const passed: LiveCreated["passed"] = [];
  let last: LiveRefused = { ok: false, status: 502, error: "No voice model to try" };
  for (const [i, model] of models.entries()) {
    let r: Response;
    try {
      r = await fetchImpl("https://api.openai.com/v1/live/sessions", {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify({ session: sessionFor(model), transport: { type: "webrtc", sdp } }),
      });
    } catch {
      last = { ok: false, status: 502, error: "Couldn't reach OpenAI" };
      passed.push({ model, status: 502 });
      continue;
    }
    const text = await r.text();
    if (r.ok) {
      const j = JSON.parse(text) as { session: { id: string }; transport: { sdp: string } };
      return { ok: true, model, sessionId: j.session.id, sdp: j.transport.sdp, passed };
    }
    const e = upstreamError(r.status, text);
    last = { ok: false, ...e };
    passed.push({ model, status: r.status, code: e.code });
    if (i === models.length - 1 || !modelUnavailable(r.status, e.code)) break;
  }
  return last;
}
