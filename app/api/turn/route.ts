import { replyTurn, type TurnRequest } from "@/lib/voice/budget-server";
import { json, openAiKey, sameOrigin } from "@/lib/voice/server";
import { guard } from "@/lib/server/limits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * Budget mode: the partner's next line.
 *   { instructions[], context[], history[{role,text}], user } → { text }
 * The words are used for this one reply and never stored or logged.
 */
const str = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max;

export async function POST(req: Request): Promise<Response> {
  if (!sameOrigin(req)) return json({ error: "Unexpected origin" }, 403);
  const key = openAiKey();
  if (!key) return json({ error: "OPENAI_API_KEY is not set on the server" }, 503);
  const limited = await guard(req, "turn");
  if (limited) return limited;
  const raw = await req.text();
  if (raw.length > 30_000) return json({ error: "Too large" }, 413);
  let b: Partial<Record<keyof TurnRequest, unknown>>;
  try {
    b = JSON.parse(raw);
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }
  const okList = (v: unknown, n: number, max: number) => Array.isArray(v) && v.length <= n && v.every((x) => str(x, max));
  const okHistory =
    Array.isArray(b.history) &&
    b.history.length <= 12 &&
    b.history.every((m) => m && typeof m === "object" && ((m as { role?: unknown }).role === "user" || (m as { role?: unknown }).role === "assistant") && str((m as { text?: unknown }).text, 1500));
  if (!okList(b.instructions, 4, 2500) || !okList(b.context, 8, 2000) || !okHistory || !(b.user === null || str(b.user, 1500))) return json({ error: "Invalid request" }, 400);
  try {
    return json({ text: await replyTurn(key, b as unknown as TurnRequest) });
  } catch (err) {
    console.error("turn failed", err instanceof Error ? err.message.slice(0, 120) : "");
    return json({ error: "Couldn't write a reply" }, 502);
  }
}
