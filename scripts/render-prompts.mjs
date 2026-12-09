// Pre-renders the Speed round's spoken prompts (content/drills.ts) in the
// session voice with OpenAI TTS. Output: public/audio/prompts/<id>.mp3 and
// index.json. Cached by text+voice+style: a re-run only renders what changed.
//
//   NODE_USE_ENV_PROXY=1 node scripts/render-prompts.mjs   (needs OPENAI_API_KEY or the sandbox proxy)
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(root, "public/audio/prompts");
mkdirSync(outDir, { recursive: true });

// Read the prompt list straight from the TypeScript source (no build step needed).
const src = readFileSync(join(root, "content/drills.ts"), "utf8");
const prompts = [];
for (const m of src.matchAll(/\{\s*id:\s*"([^"]+)",\s*(?:name:\s*"[^"]*",\s*)?(?:say|text):\s*"([^"]+)"\s*\}/g)) prompts.push({ id: m[1], text: m[2] });
const qBlock = src.slice(src.indexOf("export const SWITCH_QUESTIONS"), src.indexOf("].map((text, i)"));
let qi = 0;
for (const m of qBlock.matchAll(/^\s*"([^"]+)",?$/gm)) prompts.push({ id: `q-${String(++qi).padStart(2, "0")}`, text: m[1] });

const VOICE = "marin";
const STYLE = "Warm, upbeat and quick, like a friendly coach running a fast, fun drill. Clear and natural, never shouty.";
const indexPath = join(outDir, "index.json");
const index = existsSync(indexPath) ? JSON.parse(readFileSync(indexPath, "utf8")) : {};
const key = process.env.OPENAI_API_KEY || "sk-dummy";
let rendered = 0;

for (const p of prompts) {
  const hash = createHash("sha256").update(`${VOICE}|${STYLE}|${p.text}`).digest("hex").slice(0, 16);
  const file = `${p.id}.mp3`;
  if (index[p.id]?.hash === hash && existsSync(join(outDir, file))) continue;
  const r = await fetch("https://api.openai.com/v1/audio/speech", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: "gpt-4o-mini-tts", voice: VOICE, input: p.text, instructions: STYLE, response_format: "mp3" }),
  });
  if (!r.ok) throw new Error(`${p.id}: TTS ${r.status} ${await r.text()}`);
  writeFileSync(join(outDir, file), Buffer.from(await r.arrayBuffer()));
  index[p.id] = { text: p.text, file, hash, voice: VOICE };
  rendered++;
}
writeFileSync(indexPath, JSON.stringify(index, null, 2) + "\n");
console.log(`${prompts.length} prompts, ${rendered} rendered`);
