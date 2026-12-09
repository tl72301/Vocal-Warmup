import { isVoice, realtimeSession } from "@/lib/voice/session-config";
import { MAX_SDP_BYTES, json, openAiKey, sameOrigin, upstreamError } from "@/lib/voice/server";
import { LAB, guard } from "@/lib/server/limits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Opens a GPT-Realtime-2.1 WebRTC call (the fallback voice), for comparison
 * with GPT-Live. Docs: POST /v1/realtime/calls, multipart form with `sdp` and
 * `session`; the response body is the SDP answer, Location holds the call id.
 */
export async function POST(req: Request): Promise<Response> {
  if (!sameOrigin(req)) return json({ error: "Unexpected origin" }, 403);
  const key = openAiKey();
  if (!key) return json({ error: "OPENAI_API_KEY is not set on the server" }, 503);
  // The comparison voice has no server-side deadline, so it runs only where the lab does.
  if (!LAB) return json({ error: "The comparison voice is off on this server." }, 403);
  const limited = await guard(req, "live");
  if (limited) return limited;

  const raw = await req.text();
  if (raw.length > MAX_SDP_BYTES) return json({ error: "Offer too large" }, 413);
  let body: { sdp?: unknown; voice?: unknown; purpose?: unknown };
  try {
    body = JSON.parse(raw);
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }
  if (typeof body.sdp !== "string" || !body.sdp.trim()) return json({ error: "An SDP offer is required" }, 400);
  const voice = isVoice(body.voice) ? body.voice : "marin";
  const purpose = body.purpose === "session" ? "session" : "lab";

  const form = new FormData();
  form.set("sdp", body.sdp);
  form.set("session", JSON.stringify(realtimeSession(voice, purpose)));
  const started = Date.now();
  const r = await fetch("https://api.openai.com/v1/realtime/calls", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}` },
    body: form,
  });
  const text = await r.text();
  if (!r.ok) {
    const e = upstreamError(r.status, text);
    console.error("realtime call creation failed", r.status, e.code ?? "");
    return json(e, r.status >= 500 ? 502 : r.status);
  }
  const callId = r.headers.get("location")?.split("/").pop() ?? null;
  return json({ sessionId: callId, sdp: text, model: "gpt-realtime-2.1", createMs: Date.now() - started }, 201);
}
