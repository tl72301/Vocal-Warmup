import { checkItems, checkPointsSaid, segmentChunk } from "@/lib/drills/openai";
import { json, openAiKey, sameOrigin } from "@/lib/voice/server";
import { guard } from "@/lib/server/limits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Yes/no checks for drills. The model labels; code counts.
 *  { kind: "items", category, items }       → { results: [{ item, valid }] }
 *  { kind: "segment", category, chunk }     → { items: string[] } (verbatim pieces)
 *  { kind: "points", points, transcript }   → { results: [{ point, said }] }
 * Nothing is logged or stored.
 */
const short = (v: unknown, max: number) => typeof v === "string" && v.trim().length > 0 && v.length <= max;

export async function POST(req: Request): Promise<Response> {
  if (!sameOrigin(req)) return json({ error: "Unexpected origin" }, 403);
  const key = openAiKey();
  if (!key) return json({ error: "OPENAI_API_KEY is not set on the server" }, 503);
  const limited = await guard(req, "check");
  if (limited) return limited;
  const raw = await req.text();
  if (raw.length > 16_000) return json({ error: "Too large" }, 413);
  let body: { kind?: unknown; category?: unknown; items?: unknown; chunk?: unknown; points?: unknown; transcript?: unknown };
  try {
    body = JSON.parse(raw);
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }
  try {
    if (body.kind === "items" && short(body.category, 80) && Array.isArray(body.items) && body.items.length <= 60 && body.items.every((i) => short(i, 80))) {
      const { verdicts } = await checkItems(key, body.category as string, body.items as string[]);
      return json({ results: verdicts });
    }
    if (body.kind === "segment" && short(body.category, 80) && short(body.chunk, 400)) {
      return json({ items: await segmentChunk(key, body.category as string, body.chunk as string) });
    }
    if (body.kind === "points" && Array.isArray(body.points) && body.points.length <= 5 && body.points.every((p) => short(p, 200)) && short(body.transcript, 8000)) {
      return json({ results: await checkPointsSaid(key, body.points as string[], body.transcript as string) });
    }
    return json({ error: "Bad request" }, 400);
  } catch (err) {
    console.error("check failed", err instanceof Error ? err.message.slice(0, 120) : "");
    return json({ error: "Check failed" }, 502);
  }
}
