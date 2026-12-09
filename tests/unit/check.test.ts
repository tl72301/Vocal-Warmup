import { describe, expect, it } from "vitest";
import { checkFile, checkSession, formatReport, openProblems } from "@/lib/check/findings";
import { factsOf, turnsOf, type ExportedSession, type TimelineEvent } from "@/lib/check/session";

/**
 * Sessions built the way the app logs them: clock samples every half second
 * (the page clock runs on its own origin), detector events announced a little
 * after the sound with its audio time, transcript counts, round notes and
 * Game speed steps. Times below are in session seconds.
 */
interface Spec {
  mode?: ExportedSession["mode"];
  /** Audio seconds per real second. */
  rate?: number;
  plannedSec?: number;
  ranSec?: number;
  reason?: string;
  rounds: [id: string, start: number, plannedSec: number][];
  handovers?: [id: string, t: number][];
  ai: [start: number, end: number, words: number, q: boolean][];
  user: [start: number, end: number, words: number][];
  /** What the session logged it decided. */
  responses?: number[];
  steps?: [t: number, data: Record<string, number | boolean | string>][];
  end: number;
}

function session(spec: Spec): ExportedSession {
  const rate = spec.rate ?? 1;
  const audio = (t: number) => t * rate;
  const ev: TimelineEvent[] = [];
  for (let t = 0.5; t < spec.end; t += 0.5) ev.push({ t, type: "clock", at: audio(t), data: { wall: 1000 + t } });
  for (const [s, e, words, q] of spec.ai) {
    ev.push({ t: s + 0.06, type: "ai_audio_start", at: audio(s) });
    ev.push({ t: e - 0.2, type: "ai_transcript", data: { words, q } });
    ev.push({ t: e + 0.35, type: "ai_audio_end", at: audio(e) });
  }
  for (const [s, e, words] of spec.user) {
    ev.push({ t: s + 0.1, type: "speech_start", at: audio(s) });
    if (words) ev.push({ t: e + 0.3, type: "user_transcript", data: { words } });
    ev.push({ t: e + 0.5, type: "speech_end", at: audio(e) });
  }
  for (const o of spec.responses ?? []) ev.push({ t: o + 0.1, type: "response_start", at: audio(o), data: { seconds: 1 } });
  for (const [id, start, plannedSec] of spec.rounds) ev.push({ t: start, type: "note", data: { round: id, index: 0, plannedSec, resumed: false } });
  for (const [id, t] of spec.handovers ?? []) ev.push({ t, type: "note", data: { handover: id, next: "lockin" } });
  for (const [t, data] of spec.steps ?? []) ev.push({ t, type: "game", data });
  ev.push({ t: spec.end, type: "note", data: { finished: spec.reason ?? "time", plannedSec: spec.plannedSec ?? 300, ranSec: spec.ranSec ?? 300 } });
  // Same order as a log: by time, a round's note before what happens in it.
  ev.sort((a, b) => a.t - b.t || (a.type === "note" ? -1 : b.type === "note" ? 1 : 0));
  return { mode: spec.mode ?? "quick", lengthMin: 5, startedAt: "2026-01-01T10:00:00.000Z", plannedSec: spec.plannedSec ?? 300, ranSec: spec.ranSec ?? 300, reason: spec.reason ?? "time", timeline: ev, kind: "warmup" };
}

const codes = (xs: { code: string }[]) => xs.map((x) => x.code);

/** A speaker who keeps going, with a half-second breath every ~8 s. */
function talk(from: number, to: number): [number, number, number][] {
  const out: [number, number, number][] = [];
  for (let s = from; s < to; s += 8.5) out.push([s, Math.min(s + 8, to), 20]);
  return out;
}

describe("the numbers-file checker", () => {
  it("finds an opening that wasn't measured (a sound over the partner's ask) and the long answer that followed; today's code is clean", () => {
    const s = session({
      rounds: [["game", 100, 105], ["lockin", 205, 45]],
      handovers: [["game", 193]],
      // The partner asks for the opening, talks through a short sound from the mic, and ends with a short tail.
      ai: [[101, 105, 12, false], [105.4, 105.9, 1, true], [141, 147, 15, true]],
      user: [[101.3, 101.9, 0], ...talk(107.5, 139), ...talk(148, 189)],
      // As it ran: the opening never measured, so the long answer was taken for the opening.
      responses: [148],
      steps: [[100, { step: "ask", kind: "opener", level: 2 }], [148, { step: "queue", kind: "question", level: 2 }]],
      end: 250,
    });
    const r = checkSession(s);
    expect(codes(r.asRan)).toEqual(expect.arrayContaining(["opening_missed", "long_answer"]));
    expect(openProblems(r)).toEqual([]);
    expect(codes(r.notes)).toEqual(expect.arrayContaining(["echo", "opening"]));
  });

  it("finds a cut into an opening the partner interrupted early; today's code keeps it protected", () => {
    const s = session({
      mode: "presentation",
      rounds: [["game", 100, 105], ["lockin", 205, 45]],
      ai: [[101, 104, 10, true], [118, 121, 8, true]],
      user: [...talk(106, 114), ...talk(122, 156)],
      responses: [106, 122],
      steps: [
        [100, { step: "ask", kind: "opener", level: 2, openerMin: 26, openerMax: 35 }],
        [106, { step: "queue", kind: "question", level: 2 }],
        [122, { step: "queue", kind: "question", level: 2 }],
        [147, { step: "move_on", cutIn: false }],
        [155, { step: "move_on", cutIn: true }],
      ],
      end: 250,
    });
    const r = checkSession(s);
    expect(codes(r.asRan)).toEqual(expect.arrayContaining(["opening_cut_in", "opening_moved_on"]));
    expect(r.today.filter((x) => x.severity === "problem")).toEqual([]);
    expect(r.notes.find((x) => x.code === "partner_in_opening")?.text).toMatch(/12 s into your opening/);
  });

  it("measures in real time when the audio clock runs slow", () => {
    const s = session({
      rate: 0.8,
      rounds: [["loosen", 10, 60], ["speed", 70, 90]],
      ai: [[11, 14, 10, true]],
      user: [[15.5, 20, 12]],
      responses: [15.5],
      end: 100,
    });
    const f = factsOf(s);
    expect(f.clockRate).toBeCloseTo(0.8, 2);
    // The partner's turn and the answer are where they happened, in session time.
    expect(turnsOf(f)[0].start).toBeCloseTo(11, 1);
    expect(f.user[0].start).toBeCloseTo(15.5, 1);
    const r = checkSession(s);
    expect(codes(r.notes)).toContain("slow_clock");
    expect([...r.asRan, ...r.today]).toEqual([]);
  });

  it("files from before the clock was logged: times come from a line through the voice's starts", () => {
    const s = session({
      rate: 0.8,
      rounds: [["loosen", 10, 60], ["speed", 70, 90]],
      ai: [[11, 14, 10, true], [22, 25, 9, true], [40, 43, 8, true]],
      user: [[15.5, 20, 12], [26, 30, 10]],
      responses: [15.5, 26],
      end: 100,
    });
    s.timeline = s.timeline.filter((e) => e.type !== "clock");
    const f = factsOf(s);
    expect(f.clockRate).toBeCloseTo(0.8, 2);
    expect(Math.abs(turnsOf(f)[0].start - 11)).toBeLessThan(0.1);
    expect(Math.abs(f.user[1].start - 26)).toBeLessThan(0.1);
    const r = checkSession(s);
    expect([...r.asRan, ...r.today]).toEqual([]);
  });

  it("flags an answer to a question that was never measured, outside Game speed too", () => {
    const s = session({ rounds: [["loosen", 10, 60]], ai: [[11, 14, 10, true]], user: [[15.5, 20, 12]], responses: [], end: 80 });
    expect(codes(checkSession(s).asRan)).toEqual(["answer_missed"]);
    expect(checkSession(s).today).toEqual([]);
  });

  it("flags a session that ended off its plan, and skips files without a timeline", () => {
    const late = session({ rounds: [["loosen", 10, 60]], ai: [], user: [], ranSec: 316, end: 80 });
    expect(codes(checkSession(late).notes)).toContain("off_time");
    const old = { ...late, timeline: undefined as unknown as TimelineEvent[] };
    const [r] = checkFile({ sessions: [old] });
    expect(codes(r.notes)).toEqual(["no_timeline"]);
    expect(formatReport([r])).toMatch(/nothing to check/);
  });
});
