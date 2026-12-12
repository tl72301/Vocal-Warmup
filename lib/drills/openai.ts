import "server-only";
import { pointsSaid, type Said } from "@/lib/drills/points";

/**
 * Backend calls for drills, shared by the API routes and the networked tests.
 * The model only labels (valid / invalid, said / not said) or splits text
 * into verbatim pieces. It never counts, scores or times anything (rule 2).
 */

const CHECK_MODEL = "gpt-6-luna";
const TRANSCRIBE_MODEL = "gpt-transcribe";

export interface Verdict {
  item: string;
  valid: boolean;
}

async function respond(key: string, instructions: string, input: string, schema: object, name: string) {
  const r = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: CHECK_MODEL,
      reasoning: { effort: "none" },
      instructions,
      input,
      store: false,
      text: { format: { type: "json_schema", name, strict: true, schema } },
    }),
  });
  const j = (await r.json()) as {
    output?: { type: string; content?: { type: string; text?: string }[] }[];
    usage?: { input_tokens: number; output_tokens: number };
    error?: { message?: string };
  };
  if (!r.ok) throw new Error(j.error?.message ?? `check failed (${r.status})`);
  const text = j.output?.find((o) => o.type === "message")?.content?.find((c) => c.type === "output_text")?.text ?? "{}";
  return { data: JSON.parse(text) as unknown, usage: j.usage };
}

const VALID_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["results"],
  properties: {
    results: {
      type: "array",
      items: { type: "object", additionalProperties: false, required: ["item", "valid"], properties: { item: { type: "string" }, valid: { type: "boolean" } } },
    },
  },
};

const VALID_INSTRUCTIONS = `You referee a quick spoken word game. The player was given a category and named things out loud; the items come from a speech transcript.
For each item, decide whether it is a member of the category.
Be fair and inclusive: accept common names, everyday words, brands, nicknames, regional names and small spelling or transcription slips that clearly refer to a valid member.
Mark false: things that are not members of the category, filler words, and fragments that are not a thing on their own.
Return every item exactly as given, once each, in the same order, with valid true or false. Do not add, merge, reword or explain items.`;

/** Valid / invalid for each item. Items missing from the model's answer are left out (the browser then leaves the sprint unmeasured). */
export async function checkItems(key: string, category: string, items: string[]): Promise<{ verdicts: Verdict[]; usage?: object }> {
  if (!items.length) return { verdicts: [] };
  const input = `Category: ${category}\nItems:\n${items.map((i) => `- ${i}`).join("\n")}`;
  const { data, usage } = await respond(key, VALID_INSTRUCTIONS, input, VALID_SCHEMA, "item_checks");
  const results = ((data as { results?: Verdict[] }).results ?? []).filter((v) => typeof v?.item === "string");
  const byItem = new Map(results.map((v) => [v.item.trim().toLowerCase(), v.valid === true]));
  return { verdicts: items.flatMap((item) => (byItem.has(item.trim().toLowerCase()) ? [{ item, valid: byItem.get(item.trim().toLowerCase())! }] : [])), usage };
}

const SEGMENT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["items"],
  properties: { items: { type: "array", items: { type: "string" } } },
};

/**
 * Split a run-on chunk ("dog cat horse zebra") into the items named, using
 * only words from the chunk. Pieces that are not verbatim are dropped.
 */
export async function segmentChunk(key: string, category: string, chunk: string): Promise<string[]> {
  const { data } = await respond(
    key,
    "Split a speech transcript fragment from a word game into the separate things the player named. Copy each thing exactly as it appears in the fragment, in order. Do not add, correct or reword anything. Leave out filler words.",
    `Category: ${category}\nFragment: ${chunk}`,
    SEGMENT_SCHEMA,
    "segments",
  );
  const lower = chunk.toLowerCase();
  return ((data as { items?: string[] }).items ?? []).filter((p) => typeof p === "string" && p.trim() && lower.includes(p.trim().toLowerCase()));
}

const SAID_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["results"],
  properties: {
    results: {
      type: "array",
      items: { type: "object", additionalProperties: false, required: ["point", "said"], properties: { point: { type: "string" }, said: { type: "boolean" } } },
    },
  },
};

/**
 * Lock in: was each key point said (in any wording) in the transcript? Yes or no each.
 * A point the model leaves out of its answer is unknown (null), not "not said".
 */
export async function checkPointsSaid(key: string, points: string[], transcript: string): Promise<{ point: string; said: Said }[]> {
  if (!points.length) return [];
  const { data } = await respond(
    key,
    "A person was asked to say their key points out loud. For each key point, decide whether they said it in the transcript, in any wording that keeps its meaning. Return every key point exactly as given, once each, with said true or false.",
    `Key points:\n${points.map((p) => `- ${p}`).join("\n")}\n\nTranscript:\n${transcript}`,
    SAID_SCHEMA,
    "points_said",
  );
  const said = pointsSaid(points, (data as { results?: unknown }).results);
  return points.map((point, i) => ({ point, said: said[i] }));
}

/** Transcribe a short recording (a sprint). Context helps with lists and fillers. */
export async function transcribe(key: string, audio: Blob, filename: string, category?: string): Promise<string> {
  const form = new FormData();
  form.set("model", TRANSCRIBE_MODEL);
  form.set("file", audio, filename);
  if (category) form.set("prompt", `Someone quickly naming ${category}, one after another, with pauses and filler words like um and uh.`);
  form.append("languages[]", "en");
  const r = await fetch("https://api.openai.com/v1/audio/transcriptions", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}` },
    body: form,
  });
  const j = (await r.json()) as { text?: string; error?: { message?: string } };
  if (!r.ok) throw new Error(j.error?.message ?? `transcription failed (${r.status})`);
  return j.text ?? "";
}
