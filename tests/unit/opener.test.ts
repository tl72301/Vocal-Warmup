import { describe, expect, it } from "vitest";
import { openerSeconds, openerWindow } from "@/lib/drills/opener";

describe("opener timer", () => {
  it("runs from the first word to the last before a long silence", () => {
    const segs = [
      { start: 10.4, end: 30 },
      { start: 31.5, end: 52 }, // 1.5 s breath: same opener
      { start: 53, end: 78.2 },
      { start: 85, end: 90 }, // 6.8 s later: a new turn
    ];
    expect(openerSeconds(segs, 10)).toBeCloseTo(67.8, 6);
  });

  it("stops when the AI speaks again", () => {
    expect(openerSeconds([{ start: 5, end: 40 }], 4.8, 30)).toBeCloseTo(25, 6);
  });

  it("is null when the user never starts", () => {
    expect(openerSeconds([], 10)).toBeNull();
  });

  it("uses 60–90 s for Interview and the user's own target for Presentation", () => {
    expect(openerWindow("interview")).toEqual([60, 90]);
    expect(openerWindow("presentation", 120)).toEqual([102, 138]);
    expect(openerWindow("exam")).toBeNull();
  });
});
