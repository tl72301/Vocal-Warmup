/**
 * From a sprint transcript to countable items. Pure.
 *
 * Code does the counting (rule 2): it splits the transcript into items, drops
 * fillers, folds "a dog" / "dogs" / "Dog" into one key, and removes duplicates.
 * A backend model only says valid or invalid for each item; `countValid` counts.
 */

export interface Item {
  /** As spoken (cleaned), for display and for the validity check. */
  text: string;
  /** Normalized identity: lowercase, no article, singular. */
  key: string;
}

/** Hesitations and connective words that are never items. */
const FILLER_PHRASES = [
  "let me think",
  "let's see",
  "lets see",
  "what else",
  "you know",
  "i guess",
  "i mean",
  "how about",
  "and also",
  "oh and",
  "another one",
  "um",
  "umm",
  "uh",
  "uhh",
  "uhm",
  "er",
  "erm",
  "ah",
  "hmm",
  "hm",
  "mm",
  "like",
  "okay",
  "ok",
  "so",
  "oh",
  "well",
  "and",
  "also",
  "maybe",
  "yeah",
  "then",
  "more",
  "um,",
];

const FILLER_RE = new RegExp(`^(?:${FILLER_PHRASES.map((f) => f.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})\\b\\s*`, "i");
const FILLER_END_RE = new RegExp(`\\s*\\b(?:${FILLER_PHRASES.map((f) => f.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})$`, "i");
const ARTICLE_RE = /^(?:a|an|the|some)\s+/i;

const IRREGULAR: Record<string, string> = {
  mice: "mouse",
  geese: "goose",
  children: "child",
  people: "person",
  men: "man",
  women: "woman",
  teeth: "tooth",
  feet: "foot",
  oxen: "ox",
  knives: "knife",
  wolves: "wolf",
  leaves: "leaf",
  loaves: "loaf",
  halves: "half",
  shelves: "shelf",
  calves: "calf",
  wives: "wife",
  lives: "life",
  potatoes: "potato",
  tomatoes: "tomato",
  heroes: "hero",
  cacti: "cactus",
  fungi: "fungus",
};

/** Words that end in "s" but are not plurals. */
const KEEP_S = new Set(["bus", "gas", "glass", "grass", "class", "chess", "dress", "boss", "moss", "lens", "news", "series", "species", "jeans", "pants", "shorts", "scissors", "glasses", "tennis", "texas", "kansas", "arkansas", "illinois", "paris", "athens", "brussels", "los", "angeles", "christmas", "hummus", "octopus", "walrus", "hippopotamus", "rhinoceros", "asparagus", "citrus", "lotus", "iris", "cactus", "bass", "harps", "chaos", "canvas", "atlas"]);

function singular(word: string): string {
  const w = word.toLowerCase();
  if (IRREGULAR[w]) return IRREGULAR[w];
  if (w.length <= 3 || KEEP_S.has(w)) return w;
  if (w.endsWith("ies") && w.length > 4) return `${w.slice(0, -3)}y`;
  if (/(?:ss|x|z|ch|sh)es$/.test(w)) return w.slice(0, -2);
  if (w.endsWith("s") && !/(?:ss|us|is|ous)$/.test(w)) return w.slice(0, -1);
  return w;
}

/** Normalized identity of an item. */
export function itemKey(text: string): string {
  const words = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s'-]/gu, " ")
    .replace(ARTICLE_RE, "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!words.length) return "";
  words[words.length - 1] = singular(words[words.length - 1]);
  return words.join(" ");
}

/** Strip fillers and articles from the edges of a chunk; null if nothing is left. */
export function cleanChunk(chunk: string): string | null {
  let c = chunk.replace(/[“”"]/g, "").replace(/\s+/g, " ").trim();
  for (let i = 0; i < 8; i++) {
    const before = c;
    c = c.replace(/^[\s,.;:!?…-]+|[\s,.;:!?…-]+$/g, "");
    c = c.replace(FILLER_RE, "").replace(FILLER_END_RE, "");
    c = c.replace(ARTICLE_RE, "");
    if (c === before) break;
  }
  c = c.trim();
  return c && /[\p{L}\p{N}]/u.test(c) ? c : null;
}

/** Split a transcript into candidate chunks at punctuation and at "and". */
export function splitTranscript(transcript: string): string[] {
  return transcript
    .replace(/\s+(?:and|or|then)\s+/gi, ", ")
    .split(/[,;.!?:\n…]+|\s[-–—]\s/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** A chunk this long with no punctuation is probably several items run together. */
export function looksLikeSeveralItems(chunk: string): boolean {
  return chunk.split(/\s+/).length >= 4;
}

/** Every cleaned item in order (duplicates kept; `uniqueItems` removes them). */
export function extractItems(transcript: string): Item[] {
  const out: Item[] = [];
  for (const raw of splitTranscript(transcript)) {
    const text = cleanChunk(raw);
    if (!text) continue;
    const key = itemKey(text);
    if (key) out.push({ text, key });
  }
  return out;
}

export function uniqueItems(items: Item[]): Item[] {
  const seen = new Set<string>();
  return items.filter((i) => (seen.has(i.key) ? false : (seen.add(i.key), true)));
}

/**
 * The sprint count: distinct items judged valid. Verdicts are keyed by item
 * key; an item with no verdict does not count.
 */
export function countValid(items: Item[], verdicts: Map<string, boolean>): number {
  let n = 0;
  for (const i of uniqueItems(items)) if (verdicts.get(i.key) === true) n++;
  return n;
}
