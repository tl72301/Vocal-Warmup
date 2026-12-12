import { describe, expect, it } from "vitest";
import { countValid, extractItems, itemKey, uniqueItems } from "@/lib/drills/items";
import { scoreSprint } from "@/lib/drills/sprint";

describe("items", () => {
  it("splits a list, drops fillers and articles", () => {
    const items = extractItems("Um, dog, cat, uh, a horse, what else, the zebra and polar bear.");
    expect(items.map((i) => i.text)).toEqual(["dog", "cat", "horse", "zebra", "polar bear"]);
  });

  it("folds case, articles and plurals into one key", () => {
    expect(itemKey("Apples")).toBe(itemKey("an apple"));
    expect(itemKey("Berries")).toBe("berry");
    expect(itemKey("boxes")).toBe("box");
    expect(itemKey("mice")).toBe("mouse");
    expect(itemKey("glass")).toBe("glass");
    expect(itemKey("Texas")).toBe("texas");
    expect(itemKey("French horns")).toBe("french horn");
  });

  it("counts distinct valid items only", () => {
    const items = extractItems("dog, cat, dog, dogs, table, cat.");
    expect(uniqueItems(items).map((i) => i.key)).toEqual(["dog", "cat", "table"]);
    const verdicts = new Map([
      ["dog", true],
      ["cat", true],
      ["table", false],
    ]);
    expect(countValid(items, verdicts)).toBe(2);
  });

  it("returns nothing for a sprint of only hesitations", () => {
    expect(extractItems("Um... uh, let me think. Hmm. What else?")).toEqual([]);
  });
});

describe("scoreSprint", () => {
  it("asks the model once per distinct item and counts in code", async () => {
    const asked: string[][] = [];
    const r = await scoreSprint("animals", "Dog, cat, um, dog again, table, lions, lion.", {
      segment: async (_c, chunk) => [chunk],
      check: async (_c, items) => {
        asked.push(items);
        return items.map((item) => ({ item, valid: item !== "table" && item !== "dog again" }));
      },
    });
    expect(asked).toHaveLength(1);
    expect(asked[0]).toEqual(["Dog", "cat", "dog again", "table", "lions"]);
    expect(r.count).toBe(3);
  });

  it("splits a run-on chunk with the model, keeping only verbatim pieces", async () => {
    const r = await scoreSprint("animals", "dog cat horse zebra", {
      segment: async () => ["dog", "cat", "horse", "zebra"],
      check: async (_c, items) => items.map((item) => ({ item, valid: true })),
    });
    expect(r.count).toBe(4);
  });

  // A failed or incomplete check leaves the sprint unmeasured: never a silent undercount or zero.
  it("a split that fails leaves the sprint unmeasured instead of checking the whole run-on as one item", async () => {
    const check = async (_c: string, items: string[]) => items.map((item) => ({ item, valid: true }));
    await expect(scoreSprint("animals", "dog cat horse zebra", { segment: async () => Promise.reject(new Error("offline")), check })).rejects.toThrow(/split/);
  });

  it("a check that leaves items out leaves the sprint unmeasured", async () => {
    await expect(
      scoreSprint("animals", "Dog, cat, horse.", { segment: async (_c, chunk) => [chunk], check: async () => [{ item: "Dog", valid: true }] }),
    ).rejects.toThrow(/check/);
  });

  it("a split that finds nothing verbatim keeps the chunk as it was said", async () => {
    const r = await scoreSprint("animals", "dog cat horse zebra", { segment: async () => [], check: async (_c, items) => items.map((item) => ({ item, valid: false })) });
    expect(r.items.map((i) => i.text)).toEqual(["dog cat horse zebra"]);
  });
});
