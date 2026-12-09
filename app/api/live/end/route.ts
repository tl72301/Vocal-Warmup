import { after } from "next/server";
import { holdThenEnd, liveHoldDeps, selfOrigin, verifyDeadline } from "@/lib/server/deadline";
import { json, openAiKey } from "@/lib/voice/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * The next leg of a voice session's deadline (see lib/server/deadline.ts).
 * Only the server calls this, with a signed { id, deadline }: it keeps waiting
 * and ends the session at the deadline. Nothing else is accepted.
 */
export async function POST(req: Request): Promise<Response> {
  const key = openAiKey();
  if (!key) return json({ error: "Not configured" }, 503);
  const raw = await req.text();
  if (raw.length > 2000) return json({ error: "Too large" }, 413);
  let b: { id?: unknown; deadline?: unknown; sig?: unknown };
  try {
    b = JSON.parse(raw);
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }
  if (typeof b.id !== "string" || typeof b.deadline !== "number" || typeof b.sig !== "string" || !verifyDeadline(b.id, b.deadline, b.sig)) return json({ error: "Not allowed" }, 403);
  const { id, deadline } = b as { id: string; deadline: number };
  const origin = selfOrigin(req);
  after(async () => {
    const how = await holdThenEnd(id, deadline, liveHoldDeps(origin, key));
    if (how === "ended_early") console.error("live deadline: hand-over failed, session ended early");
    if (how === "left_open") console.warn("live deadline: this deployment is behind a login wall, so the session is left to the browser's caps");
  });
  return json({ ok: true }, 202);
}
