import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkItems, segmentChunk, transcribe } from "@/lib/drills/openai";
import { scoreSprint } from "@/lib/drills/sprint";

/**
 * Sprint accuracy: the sprint pipeline's count matches the hand count on at least
 * 95% of 40 recordings. Runs the real pipeline: gpt-transcribe → code splits
 * and de-duplicates → gpt-6-luna labels valid/invalid → code counts.
 *
 * Model answers are cached in tests/drills/results/cache.json so the replay
 * test (tests/unit/sprint-replay.test.ts) re-counts offline, identically.
 */

const dir = join(__dirname, "fixtures");
const resultsDir = join(__dirname, "results");
const cachePath = join(resultsDir, "cache.json");
const key = process.env.OPENAI_API_KEY || "sk-dummy";

interface Fixture {
  id: number;
  file: string;
  category: string;
  handCount: number;
  noise: unknown;
  script: string;
}

describe("sprint counts vs hand counts (40 recordings)", () => {
  const manifest = JSON.parse(readFileSync(join(dir, "sprints.json"), "utf8")) as { sprints: Fixture[] };
  mkdirSync(resultsDir, { recursive: true });
  const cache: { transcripts: Record<string, string>; checks: Record<string, boolean>; segments: Record<string, string[]> } = existsSync(cachePath)
    ? JSON.parse(readFileSync(cachePath, "utf8"))
    : { transcripts: {}, checks: {}, segments: {} };

  it("matches on at least 95%", async () => {
    const rows: { id: number; category: string; hand: number; counted: number; match: boolean; transcript: string; items: string[] }[] = [];
    for (const f of manifest.sprints) {
      const tk = `s${f.id}`;
      if (cache.transcripts[tk] === undefined) {
        const wav = readFileSync(join(dir, f.file));
        cache.transcripts[tk] = await transcribe(key, new Blob([wav], { type: "audio/wav" }), "sprint.wav", f.category);
      }
      const transcript = cache.transcripts[tk];
      const r = await scoreSprint(f.category, transcript, {
        segment: async (cat, chunk) => {
          const k = `${cat}|${chunk}`;
          cache.segments[k] ??= await segmentChunk(key, cat, chunk);
          return cache.segments[k];
        },
        check: async (cat, items) => {
          const missing = items.filter((i) => cache.checks[`${cat}|${i.toLowerCase()}`] === undefined);
          if (missing.length) {
            const { verdicts } = await checkItems(key, cat, missing);
            for (const v of verdicts) cache.checks[`${cat}|${v.item.toLowerCase()}`] = v.valid;
          }
          return items.map((item) => ({ item, valid: cache.checks[`${cat}|${item.toLowerCase()}`] === true }));
        },
      });
      rows.push({ id: f.id, category: f.category, hand: f.handCount, counted: r.count, match: r.count === f.handCount, transcript, items: r.items.map((i) => i.text) });
      writeFileSync(cachePath, JSON.stringify(cache, null, 2));
    }
    const matched = rows.filter((r) => r.match).length;
    writeFileSync(join(resultsDir, "gate.json"), JSON.stringify({ matched, total: rows.length, rows }, null, 2));
    console.table(rows.map(({ id, category, hand, counted, match }) => ({ id, category, hand, counted, match })));
    console.log(`matched ${matched}/${rows.length}`);
    expect(rows).toHaveLength(40);
    expect(matched / rows.length).toBeGreaterThanOrEqual(0.95);
  });
});

describe("run-on transcripts (no punctuation between items)", () => {
  // Synthetic voices come back punctuated item by item; real speech often does not.
  const cases = [
    { category: "animals", transcript: "dog cat horse zebra polar bear um lion", expect: 6 },
    { category: "fruits", transcript: "Apple banana uh mango apples kiwi", expect: 4 },
    { category: "countries", transcript: "France Japan Paris Brazil New Zealand", expect: 4 },
  ];
  for (const c of cases) {
    it(`${c.category}: "${c.transcript}" → ${c.expect}`, async () => {
      const r = await scoreSprint(c.category, c.transcript, {
        segment: (cat, chunk) => segmentChunk(key, cat, chunk),
        check: async (cat, items) => (await checkItems(key, cat, items)).verdicts,
      });
      expect(r.count).toBe(c.expect);
    });
  }
});
