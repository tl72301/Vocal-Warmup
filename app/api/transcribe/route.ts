import { transcribe } from "@/lib/drills/openai";
import { json, openAiKey, sameOrigin } from "@/lib/voice/server";
import { guard } from "@/lib/server/limits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * A short recording (a 30-second sprint, a number-check answer, a budget-mode
 * turn) → text. Not stored or logged. The app records at 32 kbit/s, so 700 KB
 * is nearly three minutes: the cap bounds the minutes a caller can have
 * transcribed, which is what is billed.
 */
const MAX_BYTES = 700 * 1024;

export async function POST(req: Request): Promise<Response> {
  if (!sameOrigin(req)) return json({ error: "Unexpected origin" }, 403);
  const key = openAiKey();
  if (!key) return json({ error: "OPENAI_API_KEY is not set on the server" }, 503);
  const limited = await guard(req, "transcribe");
  if (limited) return limited;
  const len = Number(req.headers.get("content-length") ?? 0);
  if (len > MAX_BYTES + 4096) return json({ error: "Too large" }, 413);
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return json({ error: "Expected multipart form data" }, 400);
  }
  const file = form.get("audio");
  const category = form.get("category");
  if (!(file instanceof Blob) || file.size === 0 || file.size > MAX_BYTES) return json({ error: "Audio required" }, 400);
  const cat = typeof category === "string" && category.length <= 80 ? category : undefined;
  const name = file.type.includes("wav") ? "sprint.wav" : file.type.includes("mp4") ? "sprint.mp4" : file.type.includes("ogg") ? "sprint.ogg" : "sprint.webm";
  try {
    return json({ text: await transcribe(key, file, name, cat) });
  } catch (err) {
    console.error("transcribe failed", err instanceof Error ? err.message.slice(0, 120) : "");
    return json({ error: "Transcription failed" }, 502);
  }
}
