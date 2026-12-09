import { speak } from "@/lib/voice/budget-server";
import { json, openAiKey, sameOrigin } from "@/lib/voice/server";
import { guard } from "@/lib/server/limits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** Budget mode: one line of the partner's speech as audio. { text } → MP3. Not stored or logged. */
export async function POST(req: Request): Promise<Response> {
  if (!sameOrigin(req)) return json({ error: "Unexpected origin" }, 403);
  const key = openAiKey();
  if (!key) return json({ error: "OPENAI_API_KEY is not set on the server" }, 503);
  const limited = await guard(req, "speak");
  if (limited) return limited;
  let b: { text?: unknown };
  try {
    b = (await req.json()) as { text?: unknown };
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }
  if (typeof b.text !== "string" || !b.text.trim() || b.text.length > 700) return json({ error: "Text required" }, 400);
  try {
    const audio = await speak(key, b.text.trim());
    return new Response(audio, { status: 200, headers: { "Content-Type": "audio/mpeg", "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("speak failed", err instanceof Error ? err.message.slice(0, 120) : "");
    return json({ error: "Couldn't make the audio" }, 502);
  }
}
