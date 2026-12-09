import { DEMO, LAB, sharedCounters } from "@/lib/server/limits";
import { json, openAiKey } from "@/lib/voice/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Settings → "API key status", and whether this is the hosted demo. Says only whether the server has a key; never the key. */
export async function GET(): Promise<Response> {
  return json({ key: openAiKey() !== null, demo: DEMO, lab: LAB, sharedCounters });
}
