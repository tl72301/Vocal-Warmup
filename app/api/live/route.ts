import { isEagerness, isVoice, liveModels, liveSession } from "@/lib/voice/session-config";
import { createLiveSession } from "@/lib/voice/live-create";
import { setting } from "@/lib/setting";
import { after } from "next/server";
import { holdThenEnd, liveHoldDeps, selfOrigin } from "@/lib/server/deadline";
import { DEMO, DEMO_SESSION_SEC, LAB, LAB_SESSION_SEC, SESSION_SEC, guard } from "@/lib/server/limits";
import { MAX_SDP_BYTES, json, openAiKey, sameOrigin } from "@/lib/voice/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// The function stays alive to end the session at its deadline (lib/server/deadline.ts).
export const maxDuration = 300;

/**
 * Opens a GPT-Live WebRTC session. The browser sends its SDP offer; we add the
 * session config and the API key server-side and return OpenAI's SDP answer.
 * Docs: POST /v1/live/sessions with { session, transport: { type: "webrtc", sdp } }.
 * The model is the server's (VOCAL_WARMUP_LIVE_MODEL can roll it back); the browser may choose
 * the voice and how readily it replies in a pause (`eagerness`), nothing else.
 * Nothing about the conversation passes through or is stored here.
 */
export async function POST(req: Request): Promise<Response> {
  if (!sameOrigin(req)) return json({ error: "Unexpected origin" }, 403);
  const key = openAiKey();
  if (!key) return json({ error: "OPENAI_API_KEY is not set on the server" }, 503);

  const raw = await req.text();
  if (raw.length > MAX_SDP_BYTES) return json({ error: "Offer too large" }, 413);
  let body: { sdp?: unknown; voice?: unknown; purpose?: unknown; eagerness?: unknown };
  try {
    body = JSON.parse(raw);
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }
  if (typeof body.sdp !== "string" || !body.sdp.trim()) return json({ error: "An SDP offer is required" }, 400);
  const voice = isVoice(body.voice) ? body.voice : "marin";
  const purpose = body.purpose === "session" ? "session" : "lab";
  // The open-ended lab would spend the shared key: off in production unless VOCAL_WARMUP_LAB=1, never in the demo.
  if (purpose !== "session" && !LAB) return json({ error: DEMO ? "The voice lab is off in the hosted demo." : "The voice lab is off on this server." }, 403);
  const limited = await guard(req, "live");
  if (limited) return limited;

  const eagerness = isEagerness(body.eagerness) ? body.eagerness : undefined;

  const started = Date.now();
  const result = await createLiveSession(key, body.sdp, (model) => liveSession(voice, purpose, { model, eagerness }), liveModels(setting("LIVE_MODEL")));
  if (!result.ok) {
    console.error("live session creation failed", result.status, result.code ?? "");
    return json({ status: result.status, error: result.error, code: result.code }, result.status >= 500 ? 502 : result.status);
  }
  for (const p of result.passed) console.warn("live session: fell back from", p.model, p.status, p.code ?? "");
  // The browser is untrusted, so the server ends every session itself at a deadline, in every mode.
  const id = result.sessionId;
  const deadline = Date.now() + (DEMO ? DEMO_SESSION_SEC : purpose === "session" ? SESSION_SEC : LAB_SESSION_SEC) * 1000;
  const origin = selfOrigin(req);
  after(async () => {
    const how = await holdThenEnd(id, deadline, liveHoldDeps(origin, key));
    if (how === "ended_early") console.error("live deadline: hand-over failed, session ended early");
    if (how === "left_open") console.warn("live deadline: this deployment is behind a login wall, so the session is left to the browser's caps");
  });
  return json({ sessionId: id, sdp: result.sdp, model: result.model, eagerness: eagerness ?? "medium", createMs: Date.now() - started }, 201);
}
