import { countValid, extractItems, looksLikeSeveralItems, splitTranscript, cleanChunk, itemKey, type Item } from "./items";

/**
 * The sprint pipeline: transcript → items → (segment run-on chunks) → valid /
 * invalid per distinct item → count. The model calls are injected so the same
 * code runs in the browser (through our API routes), in the networked test (direct
 * to OpenAI) and in unit tests (stubs).
 */

export interface SprintDeps {
  segment: (category: string, chunk: string) => Promise<string[]>;
  check: (category: string, items: string[]) => Promise<{ item: string; valid: boolean }[]>;
}

export interface SprintResult {
  category: string;
  transcript: string;
  items: Item[];
  verdicts: Record<string, boolean>;
  count: number;
}

export async function scoreSprint(category: string, transcript: string, deps: SprintDeps): Promise<SprintResult> {
  // Run-on chunks without punctuation ("dog cat horse") get split verbatim.
  const items: Item[] = [];
  for (const raw of splitTranscript(transcript)) {
    const text = cleanChunk(raw);
    if (!text) continue;
    if (looksLikeSeveralItems(text)) {
      const parts = await deps.segment(category, text).catch(() => [text]);
      for (const p of parts.length ? parts : [text]) {
        const t = cleanChunk(p);
        if (t) items.push({ text: t, key: itemKey(t) });
      }
    } else {
      items.push({ text, key: itemKey(text) });
    }
  }
  const distinct: Item[] = [];
  const seen = new Set<string>();
  for (const i of items) if (i.key && !seen.has(i.key)) (seen.add(i.key), distinct.push(i));
  const checks = await deps.check(category, distinct.map((i) => i.text));
  const verdicts = new Map<string, boolean>();
  distinct.forEach((i, k) => verdicts.set(i.key, checks[k]?.valid === true));
  return { category, transcript, items, verdicts: Object.fromEntries(verdicts), count: countValid(items, verdicts) };
}

export { extractItems };
