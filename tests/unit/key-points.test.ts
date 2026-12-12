import { afterEach, describe, expect, it, vi } from "vitest";
import { checkItems, checkPointsSaid } from "@/lib/drills/openai";
import { keyPointState, pointsSaid } from "@/lib/drills/points";

/** A Responses API reply carrying `data` as the structured output. */
function reply(data: unknown) {
  return new Response(JSON.stringify({ output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(data) }] }] }), { status: 200 });
}

afterEach(() => vi.unstubAllGlobals());

describe("key points the checker didn't answer stay unknown", () => {
  it("on the server: a point missing from the model's answer is null, not 'not said'", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => reply({ results: [{ point: "Approve a one-quarter rollout", said: true }] })));
    const out = await checkPointsSaid("sk-test", ["Approve a one-quarter rollout", "The pilot cut meeting hours"], "We should approve a one-quarter rollout.");
    expect(out).toEqual([
      { point: "Approve a one-quarter rollout", said: true },
      { point: "The pilot cut meeting hours", said: null },
    ]);
  });

  it("on the server: matching ignores case and spacing; a said that isn't true/false is unknown", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => reply({ results: [{ point: "  the PILOT cut meeting hours ", said: false }, { point: "Approve a one-quarter rollout", said: "maybe" }] })));
    const out = await checkPointsSaid("sk-test", ["Approve a one-quarter rollout", "The pilot cut meeting hours"], "…");
    expect(out.map((k) => k.said)).toEqual([null, false]);
  });

  it("in the browser: answers are matched by position, then by text; anything else is unknown", () => {
    const points = ["Lead with the deadline", "Name the trade-off", "Ask for a decision"];
    expect(pointsSaid(points, [{ point: "Lead with the deadline", said: true }, { point: "Name the trade-off", said: false }])).toEqual([true, false, null]);
    expect(pointsSaid(points, [{ point: "Ask for a decision", said: true }])).toEqual([null, null, true]);
    expect(pointsSaid(points, [{ point: "Name the trade-off", said: null }])).toEqual([null, null, null]);
    expect(pointsSaid(points, "oops")).toEqual([null, null, null]);
  });
});

describe("sprint items the checker didn't answer", () => {
  it("are left out, not marked invalid (the sprint is then left unmeasured)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => reply({ results: [{ item: "dog", valid: true }] })));
    const { verdicts } = await checkItems("sk-test", "animals", ["dog", "cat"]);
    expect(verdicts).toEqual([{ item: "dog", valid: true }]);
  });
});

describe("what each key point shows", () => {
  it("checking, heard, not heard, couldn't be checked", () => {
    expect(keyPointState(null, "checking")).toBe("checking");
    expect(keyPointState(true, "checked")).toBe("heard");
    expect(keyPointState(false, "checked")).toBe("not_heard");
    // The check answered, but not for this point.
    expect(keyPointState(null, "checked")).toBe("unavailable");
    // The request failed: never "not heard", whatever the point says.
    expect(keyPointState(false, "unavailable")).toBe("unavailable");
    expect(keyPointState(null, "unavailable")).toBe("unavailable");
  });
});
