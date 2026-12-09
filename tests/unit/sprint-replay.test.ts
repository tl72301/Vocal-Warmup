import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scoreSprint } from "@/lib/drills/sprint";

/**
 * The sprint accuracy test, replayed offline: the 40 sprint transcripts and the
 * model's per-item verdicts recorded by tests/drills/sprints.gate.ts, counted
 * again by today's code. Same inputs, same counts, every time.
 */
const dir = join(__dirname, "..", "drills");
const cachePath = join(dir, "results", "cache.json");
const gatePath = join(dir, "results", "gate.json");

describe.skipIf(!existsSync(cachePath) || !existsSync(gatePath))("sprint counts, replayed", () => {
  const cache = JSON.parse(readFileSync(cachePath, "utf8"));
  const gate = JSON.parse(readFileSync(gatePath, "utf8"));
  const manifest = JSON.parse(readFileSync(join(dir, "fixtures", "sprints.json"), "utf8"));
  const deps = {
    segment: async (cat: string, chunk: string) => cache.segments[`${cat}|${chunk}`] ?? [chunk],
    check: async (cat: string, items: string[]) => items.map((item) => ({ item, valid: cache.checks[`${cat}|${item.toLowerCase()}`] === true })),
  };

  it("match the hand counts on at least 95% of 40 recordings", async () => {
    let matched = 0;
    for (const f of manifest.sprints) {
      const r = await scoreSprint(f.category, cache.transcripts[`s${f.id}`], deps);
      if (r.count === f.handCount) matched++;
    }
    expect(manifest.sprints).toHaveLength(40);
    expect(matched / 40).toBeGreaterThanOrEqual(0.95);
    expect(matched).toBe(gate.matched);
  });

  it("are identical on every replay", async () => {
    const run = async () => Promise.all(manifest.sprints.map(async (f: { id: number; category: string }) => (await scoreSprint(f.category, cache.transcripts[`s${f.id}`], deps)).count));
    const a = await run();
    for (let i = 0; i < 5; i++) expect(await run()).toEqual(a);
  });
});
