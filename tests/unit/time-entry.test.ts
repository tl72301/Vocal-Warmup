import { describe, expect, it } from "vitest";
import { parseTimeEntry } from "@/lib/time-entry";

const at = (h: number, m: number, day = 1) => new Date(2026, 11, day, h, m, 0, 0).getTime();
const NOW = at(13, 40);

describe("a typed start time", () => {
  it("reads the common ways of writing a time", () => {
    for (const t of ["2:30 pm", "2:30pm", "2.30 PM", "14:30", "1430", "2:30p", "2:30 p.m."]) expect(parseTimeEntry(t, NOW), t).toBe(at(14, 30));
    expect(parseTimeEntry("3pm", NOW)).toBe(at(15, 0));
    expect(parseTimeEntry("9", NOW)).toBe(at(21, 0));
  });

  it("with no am or pm, means the next time that comes around", () => {
    expect(parseTimeEntry("2:30", NOW)).toBe(at(14, 30));
    // 1:15 has passed this afternoon: the next one is tonight's... no, 1:15 am tomorrow.
    expect(parseTimeEntry("1:15", NOW)).toBe(at(1, 15, 2));
    expect(parseTimeEntry("11:00", at(9, 0))).toBe(at(11, 0));
  });

  it("a time that has passed today is tomorrow's", () => {
    expect(parseTimeEntry("9:00 am", NOW)).toBe(at(9, 0, 2));
  });

  it("rejects what isn't a time", () => {
    for (const t of ["", "soon", "25:00", "2:75", "13 pm", "2:3", "12345"]) expect(parseTimeEntry(t, NOW), t).toBeNull();
  });
});
