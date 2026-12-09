import { describe, expect, it } from "vitest";
import { COUNTDOWN_SEC, Conductor, GRACE_SEC } from "@/lib/conductor/conductor";
import type { LengthMin, Mode } from "@/lib/conductor/plan";

/**
 * Live minutes per session, from the conductor's own connect/release effects
 * (the voice is billed from creation to close, muted or not). This is the
 * spec's cost table, computed instead of estimated. The Success test still
 * checks the real bill on the OpenAI usage page.
 */
const LIVE_PER_MIN = 0.05; // GPT-Live, active
const PLAN_USD = 0.051; // GPT-6 Astra, one question bank (measured: tests/plan/results/gpt-6-astra.json)
const TRANSCRIBE_PER_MIN = 0.0045; // gpt-transcribe, the 30 s sprints
const CHECKS_USD = 0.001; // GPT-6 Luna item and key-point checks (measured well under this)
/** Billed before round 1: the voice connects when the mic check hears the user, a few seconds before "I'm ready". */
const PREFLIGHT_SEC = 10;

function liveSeconds(mode: Mode, lengthMin: LengthMin): { sec: number; connects: number; c: Conductor } {
  const c = new Conductor({ mode, lengthMin, eventStartsAtMs: null });
  const wall = Date.UTC(2026, 10, 28, 14, 0, 0);
  c.beginPreflight();
  let on: number | null = null;
  let sec = 0;
  let connects = 0;
  const handle = (t: number, fx: { type: string }[]) => {
    for (const e of fx) {
      if (e.type === "connect_voice") {
        on = t;
        connects++;
      }
      if ((e.type === "release_voice" || e.type === "close") && on !== null) {
        sec += t - on;
        on = null;
      }
    }
  };
  handle(-PREFLIGHT_SEC, c.heardUser());
  handle(0, c.startCountdown(0));
  for (let t = 0; t < 1200 && !c.done; t = Math.round((t + 0.1) * 10) / 10) {
    handle(t, c.tick({ mono: t, wallMs: wall + t * 1000, userSpeaking: false, ai: { speaking: false, lastStart: null, lastEnd: null } }));
  }
  return { sec, connects, c };
}

describe("cost per session", () => {
  const rows: Record<string, unknown>[] = [];
  const cases: [Mode, LengthMin][] = [
    ["interview", 5], ["interview", 10], ["interview", 15],
    ["exam", 5], ["exam", 10], ["exam", 15],
    ["presentation", 5], ["presentation", 10], ["presentation", 15],
    ["quick", 5],
  ];
  for (const [mode, len] of cases) {
    it(`${mode} ${len} min`, () => {
      const { sec, connects, c } = liveSeconds(mode, len);
      // Every mode and length runs start to finish, all four rounds, on time.
      expect(c.done).toBe(true);
      expect(c.schedule.map((r) => r.id)).toEqual(["loosen", "speed", "game", "lockin"]);
      expect(c.finished!.at - c.finished!.plannedEnd).toBeLessThanOrEqual(GRACE_SEC);
      const sprints = len * 60 >= 600 ? 2 : 1;
      const usd = (sec / 60) * LIVE_PER_MIN + PLAN_USD + sprints * 0.5 * TRANSCRIBE_PER_MIN + CHECKS_USD;
      rows.push({ session: `${mode} ${len}`, liveMin: +(sec / 60).toFixed(2), connects, usd: +usd.toFixed(3) });
      // Live time never exceeds the session plus the countdown.
      expect(sec).toBeLessThanOrEqual(len * 60 + COUNTDOWN_SEC + 10);
      expect(connects).toBe(2);
      if (mode === "interview" && len === 10) expect(usd).toBeLessThan(0.5);
    });
  }
  it("table", () => {
    if (process.env.COST_TABLE) console.table(rows);
    expect(rows.length).toBe(cases.length);
  });
});
