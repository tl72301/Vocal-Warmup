import { describe, expect, it } from "vitest";
import { turnInput, turnInstructions } from "@/lib/voice/budget-server";

describe("budget mode prompts", () => {
  const text = turnInstructions({ instructions: ["Round: Loosen up.", "Round: Lock in."], context: ["Background: a design interview."] });

  it("keeps the tone rules and drops what only a live voice needs", () => {
    expect(text).toMatch(/Never grade, rate, correct or criticize/);
    expect(text).toMatch(/only feedback you give/);
    expect(text).toMatch(/Never say a score/);
    expect(text).not.toMatch(/stay silent/);
    expect(text).not.toMatch(/Backchannel policy|Delegation policy/);
  });

  it("lists round instructions oldest first and tells the model to follow the latest", () => {
    expect(text.indexOf("Loosen up")).toBeLessThan(text.indexOf("Lock in"));
    expect(text).toMatch(/Follow the most recent/);
    expect(text).toMatch(/Background: a design interview/);
  });

  it("asks the partner to speak first when there is no user turn", () => {
    const first = turnInput({ history: [], user: null });
    expect(first).toHaveLength(1);
    expect(first[0].role).toBe("developer");
    const later = turnInput({ history: [{ role: "assistant", text: "Hi!" }], user: "Hello there" });
    expect(later.map((m) => m.role)).toEqual(["assistant", "user"]);
    expect(later[1].content).toBe("Hello there");
  });
});
