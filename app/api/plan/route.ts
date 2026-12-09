import { MAX_MATERIAL_CHARS, buildBank } from "@/lib/plan/openai";
import { json, openAiKey, sameOrigin } from "@/lib/voice/server";
import { guard } from "@/lib/server/limits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Pasted material → question bank. The material is sent to
 * OpenAI for this one call and never stored or logged here.
 *   { mode, material } → { bank }
 */
const MODES = new Set(["interview", "exam", "presentation", "quick"]);

export async function POST(req: Request): Promise<Response> {
  if (!sameOrigin(req)) return json({ error: "Unexpected origin" }, 403);
  const key = openAiKey();
  if (!key) return json({ error: "OPENAI_API_KEY is not set on the server" }, 503);
  const limited = await guard(req, "plan");
  if (limited) return limited;
  const raw = await req.text();
  if (raw.length > MAX_MATERIAL_CHARS + 2000) return json({ error: "Material is too long" }, 413);
  let body: { mode?: unknown; material?: unknown };
  try {
    body = JSON.parse(raw);
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }
  if (typeof body.mode !== "string" || !MODES.has(body.mode)) return json({ error: "Unknown mode" }, 400);
  if (typeof body.material !== "string" || body.material.trim().length < 20) return json({ error: "Add a little more material" }, 400);
  try {
    const { bank } = await buildBank(key, body.mode, body.material);
    return json({ bank });
  } catch (err) {
    console.error("plan failed", err instanceof Error ? err.message.slice(0, 120) : "");
    return json({ error: "Couldn't build questions" }, 502);
  }
}
