import { afterEach, describe, expect, it } from "vitest";
import { setting } from "@/lib/setting";

describe("server settings after the rename to Vocal Warmup", () => {
  afterEach(() => {
    delete process.env.VOCAL_WARMUP_TEST_X;
    delete process.env.ON_DECK_TEST_X;
  });

  it("reads VOCAL_WARMUP_*", () => {
    process.env.VOCAL_WARMUP_TEST_X = "1";
    expect(setting("TEST_X")).toBe("1");
  });

  it("still reads a deployment's old ON_DECK_* name, and the new name wins", () => {
    process.env.ON_DECK_TEST_X = "old";
    expect(setting("TEST_X")).toBe("old");
    process.env.VOCAL_WARMUP_TEST_X = "new";
    expect(setting("TEST_X")).toBe("new");
  });

  it("unset is undefined", () => {
    expect(setting("TEST_X")).toBeUndefined();
  });
});
