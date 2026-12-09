import "server-only";
import { SESSION_PERSONA } from "./session-config";

/**
 * Budget mode, server side: the partner's reply from a small model, and its
 * voice from text-to-speech. Turn-based, so it costs a fraction of the live
 * voice (measured: about $0.08 for ten minutes).
 * Nothing here is stored or logged (rule 4).
 */

export const TURN_MODEL = "gpt-6-luna";
export const TTS_MODEL = "gpt-4o-mini-tts";
export const TTS_VOICE = "marin";
export const TTS_STYLE = "Warm, calm and natural, like a friendly teammate just before a big moment. Easy pace.";

export interface TurnRequest {
  /** Round instructions, oldest first (the most recent wins). */
  instructions: string[];
  /** Silent context: background, and what to ask next. */
  context: string[];
  history: { role: "user" | "assistant"; text: string }[];
  /** What the user just said, or null when the partner should speak first. */
  user: string | null;
}

/** The session persona, minus what only a live, full-duplex voice needs. */
const BASE = SESSION_PERSONA.replace(/\n\nBackchannel policy:[\s\S]*$/, "").replace(" Until the first round starts, stay silent.", "");

export function turnInstructions(r: Pick<TurnRequest, "instructions" | "context">): string {
  const rounds = r.instructions.length ? `\n\nRound instructions, oldest first. Follow the most recent:\n${r.instructions.map((t) => `- ${t}`).join("\n")}` : "";
  const ctx = r.context.length ? `\n\nBackground, and what to do next (most recent last):\n${r.context.map((t) => `- ${t}`).join("\n")}` : "";
  return `${BASE}\n\nYou are taking turns: reply with only the words you say out loud, one or two short sentences, no stage directions, no lists.${rounds}${ctx}`;
}

export function turnInput(r: Pick<TurnRequest, "history" | "user">): { role: string; content: string }[] {
  const msgs = r.history.map((m) => ({ role: m.role, content: m.text }));
  if (r.user === null) msgs.push({ role: "developer" as never, content: "Speak now, following the most recent round instruction." });
  else msgs.push({ role: "user", content: r.user });
  return msgs;
}

export async function replyTurn(key: string, r: TurnRequest): Promise<string> {
  const res = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: TURN_MODEL, reasoning: { effort: "none" }, store: false, max_output_tokens: 120, instructions: turnInstructions(r), input: turnInput(r) }),
  });
  const j = (await res.json()) as { output?: { type: string; content?: { type: string; text?: string }[] }[]; error?: { message?: string } };
  if (!res.ok) throw new Error(j.error?.message ?? `turn failed (${res.status})`);
  const text = j.output?.find((o) => o.type === "message")?.content?.find((c) => c.type === "output_text")?.text ?? "";
  return text.trim().slice(0, 600);
}

export async function speak(key: string, text: string): Promise<ArrayBuffer> {
  const res = await fetch("https://api.openai.com/v1/audio/speech", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: TTS_MODEL, voice: TTS_VOICE, input: text, instructions: TTS_STYLE, response_format: "mp3" }),
  });
  if (!res.ok) throw new Error(`speech failed (${res.status})`);
  return res.arrayBuffer();
}
