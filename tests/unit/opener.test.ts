import { describe, expect, it } from "vitest";
import { openerWindow } from "@/lib/drills/opener";

describe("the opening's target length", () => {
  it("is 60–90 s for Interview and the user's own target for Presentation; other modes have none", () => {
    expect(openerWindow("interview")).toEqual([60, 90]);
    expect(openerWindow("presentation", 120)).toEqual([102, 138]);
    expect(openerWindow("exam")).toBeNull();
    expect(openerWindow("quick")).toBeNull();
  });
});
