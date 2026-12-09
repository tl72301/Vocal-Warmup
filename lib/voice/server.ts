import "server-only";

/** Shared guards for the voice session routes. */

export const MAX_SDP_BYTES = 64 * 1024;

export function openAiKey(): string | null {
  const k = process.env.OPENAI_API_KEY;
  return k && k.trim() ? k.trim() : null;
}

/** Same-origin check: the session routes are only for our own pages. */
export function sameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

/** Pull a short, safe error message out of an OpenAI error body (never echoes our request). */
export function upstreamError(status: number, body: string): { status: number; error: string; code?: string } {
  try {
    const j = JSON.parse(body) as { error?: { message?: string; code?: string } };
    return { status, error: j.error?.message?.slice(0, 300) ?? `OpenAI returned ${status}`, code: j.error?.code };
  } catch {
    return { status, error: `OpenAI returned ${status}` };
  }
}

export function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}
