import { describe, expect, it } from "vitest";
import { checkFile, checkSession, formatReport, openProblems } from "@/lib/check/findings";
import { replayDecisions } from "@/lib/check/replay";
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
  /** The partner's sounds; `ready`: its words ended on "ready" (Lock in's last words). */
  ai: [start: number, end: number, words: number, q: boolean, ready?: boolean][];
  user: [start: number, end: number, words: number][];
  /** What the session logged it decided. */
  responses?: number[];
  steps?: [t: number, data: Record<string, number | boolean | string>][];
  /** Other notes (pause, resume, a resumed round). */
  notes?: [t: number, data: Record<string, number | boolean | string>][];
  end: number;
}

function session(spec: Spec): ExportedSession {
  const rate = spec.rate ?? 1;
  const audio = (t: number) => t * rate;
  const ev: TimelineEvent[] = [];
  for (let t = 0.5; t < spec.end; t += 0.5) ev.push({ t, type: "clock", at: audio(t), data: { wall: 1000 + t } });
  for (const [s, e, words, q, ready] of spec.ai) {
    ev.push({ t: s + 0.06, type: "ai_audio_start", at: audio(s) });
    ev.push({ t: e - 0.2, type: "ai_transcript", data: ready ? { words, q, ready } : { words, q } });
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
  for (const [t, data] of spec.notes ?? []) ev.push({ t, type: "note", data });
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
      rounds: [["game", 100, 150], ["lockin", 250, 45]],
      handovers: [["game", 238]],
      // The partner asks for the opening, talks through a short sound from the mic, and ends with a short tail.
      ai: [[101, 105, 12, false], [105.4, 105.9, 1, true], [141, 147, 15, true]],
      user: [[101.3, 101.9, 0], ...talk(107.5, 139), ...talk(148, 189)],
      // As it ran: the opening never measured, so the long answer was taken for the opening.
      responses: [148],
      steps: [[100, { step: "ask", kind: "opener", level: 2 }], [148, { step: "queue", kind: "question", level: 2 }]],
      end: 300,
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
    // The partner spoke after a 4 s pause and they waited for it to finish: by its sounds the opening ended there.
    // The session still protects what came next (no cut-in today), since it can't know they were done.
    expect(r.notes.find((x) => x.code === "opening")?.text).toMatch(/your opening ran 8 s; the partner spoke 4\.0 s after you stopped/);
  });

  it("a pause mid-opening, a cut-in too close to the end, then silence before Lock in; today's code is clean", () => {
    // Shaped like a real session (slow audio clock, Something else, 5 minutes): times in session seconds.
    const s = session({
      rate: 0.83,
      rounds: [["game", 100, 105], ["lockin", 206, 44]],
      handovers: [["game", 194]],
      notes: [
        [123.5, { action: "pause" }],
        [126.2, { round: "game", index: 2, plannedSec: 80, resumed: true }],
        [126.2, { action: "resume" }],
      ],
      ai: [
        [102, 107.4, 15, true], // asks for the opening
        [134.3, 135, 2, false], // a short sound over the rest of it
        [146.3, 149.2, 9, true], // the question
        [190.2, 195, 10, false], // the cut-in, over the answer
        [198.8, 199.7, 1, false], // one word, then nothing
        [207.8, 215.4, 29, false], // Lock in
      ],
      user: [[108.9, 110.5, 4], [113.2, 121.1, 30], [127.2, 138.8, 35], [139, 141.8, 12], [150.3, 155.4, 19], [155.6, 166.6, 37], [166.9, 171.1, 16], [171.3, 175.8, 18], [178.1, 198.2, 67], [217, 230, 30]],
      responses: [108.9, 150.3, 217],
      steps: [
        [100, { step: "ask", kind: "opener", level: 2 }],
        [108.9, { step: "queue", kind: "question", level: 2 }],
        [126.2, { step: "ask", kind: "question", level: 2 }],
        [150.3, { step: "queue", kind: "question", level: 3 }],
        [180.3, { step: "move_on", cutIn: false }],
        [188.4, { step: "move_on", cutIn: true }],
      ],
      // The file stops ten seconds into the quiet after their Lock in: its ending isn't what this case is about.
      end: 240,
    });
    const r = checkSession(s);
    expect(codes(r.asRan).filter((c) => c !== "few_answers")).toEqual(["opening_lost_to_pause", "late_move_on", "late_move_on", "dead_air"]);
    expect(r.asRan.find((x) => x.code === "dead_air")!.text).toMatch(/silence after the partner wrapped up, before Lock in/);
    // Timed from the round's start, not the resume.
    expect(r.asRan.find((x) => x.code === "opening_lost_to_pause")!.text).toMatch(/^Game speed \+26\.\d s/);
    expect(openProblems(r)).toEqual([]);
    // Today: the opening carries on after the pause, no move-on in the last 30 s, and Lock in starts once the partner has wrapped up.
    expect(r.today).toEqual(expect.not.arrayContaining([expect.objectContaining({ severity: "problem" })]));
  });

  it("finds silence after a short reply to the partner's wrap-up; today's code starts Lock in", () => {
    const s = session({
      rounds: [["game", 100, 105], ["lockin", 206, 44]],
      handovers: [["game", 193]],
      ai: [
        [102, 106, 12, true], // asks for the opening
        [131.5, 135, 10, true],
        [161.5, 164, 8, true],
        [194.5, 196.5, 5, false], // the wrap-up
        [208, 214, 22, false], // Lock in
      ],
      user: [[107.5, 129.5, 70], [136.5, 159, 70], [165.5, 189, 70], [197.2, 198.4, 4], [216, 228, 30]],
      responses: [107.5, 136.5, 165.5, 216],
      steps: [
        [100, { step: "ask", kind: "opener", level: 2 }],
        [107.5, { step: "queue", kind: "question", level: 2 }],
        [136.5, { step: "queue", kind: "question", level: 2 }],
      ],
      end: 252,
    });
    const r = checkSession(s);
    const dead = r.asRan.filter((x) => x.code === "dead_air");
    expect(dead.length).toBe(1);
    expect(dead[0].text).toMatch(/: 8 s of silence after your reply to the partner's wrap-up, before Lock in/);
    expect(r.today.filter((x) => x.code === "dead_air")).toEqual([]);
  });

  it("a sound from the mic as the wrap-up ends, then a short reply: the few seconds the voice is given to answer are not a silence", () => {
    // The mic picked something up just as the partner finished, two seconds before the reply itself:
    // the session times the reply from that sound, so it reads as more than a "thanks!" and waits 4 s.
    const run = (lockAt: number) =>
      session({
        rounds: [["game", 100, lockAt - 100], ["lockin", lockAt, 44]],
        handovers: [["game", 193]],
        ai: [
          [102, 106, 12, true],
          [131.5, 135, 10, true],
          [161.5, 164, 8, true],
          [194.5, 196.14, 4, false], // the wrap-up
          [lockAt + 1, lockAt + 7, 22, false], // Lock in
        ],
        user: [[107.5, 129.5, 70], [136.5, 159, 70], [165.5, 189, 70], [196.03, 196.54, 1], [198.62, 199.98, 3], [lockAt + 9, lockAt + 20, 30]],
        responses: [107.5, 136.5, 165.5, lockAt + 9],
        steps: [
          [100, { step: "ask", kind: "opener", level: 2 }],
          [107.5, { step: "queue", kind: "question", level: 2 }],
          [136.5, { step: "queue", kind: "question", level: 2 }],
        ],
        end: lockAt + 30,
      });
    expect(checkSession(run(204.01)).asRan.filter((x) => x.code === "dead_air")).toEqual([]);
    // Left to run on, it is one.
    expect(checkSession(run(208)).asRan.find((x) => x.code === "dead_air")?.text).toMatch(/: 8 s of silence after what you said after the partner's wrap-up, before Lock in/);
    expect(checkSession(run(208)).today.filter((x) => x.code === "dead_air")).toEqual([]);
  });

  it("finds silence after more was said to the partner's wrap-up and nobody answered; today's code starts Lock in a few seconds on", () => {
    // The partner wrapped up right after the heads-up; four more seconds from the user, then nothing until the round's planned end.
    const s = session({
      rounds: [["game", 100, 105], ["lockin", 206, 44]],
      handovers: [["game", 193]],
      ai: [
        [102, 106, 12, true],
        [131.5, 135, 10, true],
        [161.5, 164, 8, true],
        [193.4, 194.9, 3, false], // the wrap-up
        [208, 214, 22, false], // Lock in
      ],
      user: [[107.5, 129.5, 70], [136.5, 159, 70], [165.5, 189, 70], [196, 200.2, 14], [216, 228, 30]],
      responses: [107.5, 136.5, 165.5, 216],
      steps: [
        [100, { step: "ask", kind: "opener", level: 2 }],
        [107.5, { step: "queue", kind: "question", level: 2 }],
        [136.5, { step: "queue", kind: "question", level: 2 }],
      ],
      end: 252,
    });
    const r = checkSession(s);
    expect(r.asRan.find((x) => x.code === "dead_air")?.text).toMatch(/: 6 s of silence after what you said after the partner's wrap-up, before Lock in/);
    const advance = replayDecisions(s).advances.find((x) => x.round === "game");
    expect(advance!.t).toBeGreaterThan(204.1);
    expect(advance!.t).toBeLessThan(204.8);
    expect(r.today.filter((x) => x.code === "dead_air")).toEqual([]);
  });

  it("finds silence after the partner answered Lock in, and a long answer from it; today's code closes a beat after 'You're ready'", () => {
    // A real five-minute session's end: the user said their point, the partner reflected it back for 16 s
    // and said they were ready, then nothing until the closing line at the planned time.
    const s = session({
      rounds: [["lockin", 250, 45]],
      ai: [
        [251, 255, 14, false], // asks for their point
        [266, 282, 48, false, true], // a long reflection ending "You're ready."
        [288, 292, 12, false], // the closing line
      ],
      user: [[257, 264, 22]],
      notes: [[288, { closing: true, voice: true }]],
      end: 295,
    });
    const r = checkSession(s);
    const quiet = r.asRan.filter((x) => x.code === "lockin_silence");
    expect(quiet.length).toBe(1);
    expect(quiet[0].text).toMatch(/^Lock in \+32\.\d s: 6 s of silence after the partner answered your Lock in/);
    expect(r.today.filter((x) => x.code === "lockin_silence")).toEqual([]);
    expect(r.notes.find((x) => x.code === "long_turn")!.text).toMatch(/longest 16 s at Lock in \+16\.\d s/);
  });

  it("doesn't count a prompt for the next point as the end of Lock in", () => {
    // Two points: the partner asks for the second (no question mark), the user thinks for 2.7 s and says it.
    const s = session({
      rounds: [["lockin", 250, 60]],
      ai: [
        [251, 255, 14, false],
        [263, 265, 7, false], // "Good. Now say the last one."
        [276, 280, 14, false, true], // "… You're ready."
      ],
      user: [[256.5, 262, 16], [267.7, 274, 18]],
      notes: [[282.5, { closing: true, voice: true }]],
      end: 286,
    });
    const r = checkSession(s);
    expect(r.today.filter((x) => x.code === "lockin_silence")).toEqual([]);
    expect(r.asRan.filter((x) => x.code === "lockin_silence")).toEqual([]);
    // Today's code closes once, two seconds or so after "You're ready", not after the prompt.
    const closes = replayDecisions(s).closes;
    expect(closes.length).toBe(1);
    expect(closes[0]).toBeGreaterThan(281.9);
    expect(closes[0]).toBeLessThan(283);
  });

  it("finds a Lock in nobody answered; today's code closes after a long quiet instead of at the planned end", () => {
    // The partner asked for their point and (wrongly) said its last words before hearing it; then nothing for 34 s.
    const s = session({
      rounds: [["lockin", 253.6, 53]],
      ai: [
        [254.6, 258.6, 22, true],
        [300.8, 304.8, 10, false], // the closing line
      ],
      user: [[259.9, 265.2, 14]],
      notes: [[299.7, { closing: true, voice: true }]],
      end: 304.8,
    });
    const r = checkSession(s);
    expect(r.asRan.find((x) => x.code === "lockin_silence")?.text).toMatch(/: 35 s of silence after you finished, before the warm-up closed/);
    expect(r.today.filter((x) => x.code === "lockin_silence")).toEqual([]);
    const closes = replayDecisions(s).closes;
    expect(closes.length).toBe(1);
    expect(closes[0]).toBeGreaterThan(277);
    expect(closes[0]).toBeLessThan(278);
  });

  it("notes a closing line that cut into the partner's last sentence", () => {
    // The points ended 7 s before the line was due; the partner was a second into its last sentence.
    const cut = session({
      rounds: [["lockin", 257.8, 51]],
      ai: [
        [266.2, 274.3, 20, true],
        [295.5, 297.9, 4, false],
        [298.3, 300.4, 5, false],
        [300.8, 302.6, 6, false], // cut off here
        [302.9, 305.8, 8, false], // the closing line
      ],
      user: [[276, 286.5, 30], [290.5, 294.7, 12]],
      notes: [[301.6, { closing: true, voice: true }]],
      end: 305.8,
    });
    expect(checkSession(cut).notes.find((x) => x.code === "closing_cut")?.text).toMatch(/closing line came while the partner was mid-sentence/);
    // The line right after the partner stopped is not a cut.
    const clean = session({
      rounds: [["lockin", 257.8, 51]],
      ai: [[266.2, 274.3, 20, true], [295.5, 300.9, 15, false, true], [302.9, 305.8, 8, false]],
      user: [[276, 286.5, 30], [290.5, 294.7, 12]],
      notes: [[301.6, { closing: true, voice: true }]],
      end: 305.8,
    });
    expect(checkSession(clean).notes.filter((x) => x.code === "closing_cut")).toEqual([]);
  });

  it("one more point after 'You're ready' and no answer: today's code closes a few seconds after it, not at the planned end", () => {
    // The robot's short run: the partner reflected the point back ending "You're ready.", the user said
    // one more point, the partner (told to stop there) said nothing, and 17 s passed to the closing line.
    const s = session({
      rounds: [["lockin", 259.5, 46]],
      ai: [
        [260.5, 263, 12, true], // asks for their point
        [271.5, 274.4, 9, false, true], // "… You're ready."
        [299.8, 303.8, 10, false], // the closing line
      ],
      user: [[264.5, 269.8, 12], [275.9, 281.2, 12]],
      notes: [[298.75, { closing: true, voice: true }]],
      end: 304,
    });
    const r = checkSession(s);
    expect(r.notes.find((x) => x.code === "partner_silent")?.text).toMatch(/silent for 19 s after you finished/);
    expect(r.today.filter((x) => x.code === "lockin_silence")).toEqual([]);
    const closes = replayDecisions(s).closes;
    expect(closes.length).toBe(1);
    expect(closes[0]).toBeGreaterThan(285);
    expect(closes[0]).toBeLessThan(286.5);
  });

  it("an answer that collided with the cut-in: today's code hands over the next question while they answer, and picks up if it stays quiet", () => {
    // A real five-minute session: a long answer was cut into, the user and the partner started together
    // twice, the partner's question came out as one word, and the answer to it was never measured. Nothing
    // new was handed over, and the partner said nothing for seven seconds, until the round wound down.
    const s = session({
      rounds: [["game", 159.6, 105], ["lockin", 255.8, 54]],
      handovers: [["game", 252.6]],
      ai: [
        [160.9, 164.3, 12, true], // asks for the opening line
        [173.8, 176.2, 9, true],
        [191.4, 196.9, 16, true],
        [226.1, 226.7, 1, false], // two tries to come in at a pause, talked over
        [227.8, 228.0, 1, false],
        [233.96, 235.24, 6, false], // the cut-in's first words
        [236.5, 237.5, 3, false], // the question, given up when they spoke again
        [239.05, 239.5, 1, true], // one word, asking
        [253.4, 254.3, 4, false], // the round's wrap-up
      ],
      user: [[166, 172.2, 14], [176.5, 190, 30], ...talk(199.1, 231.4), [232.2, 235.3, 8], [236.6, 237.9, 4], [241.6, 246.6, 14]],
      responses: [166, 176.5, 199.1],
      steps: [
        [159.6, { step: "ask", kind: "opener", level: 2 }],
        [166.2, { step: "queue", kind: "question", level: 2, replace: false }],
        [176.6, { step: "queue", kind: "question", level: 3, replace: false }],
        [199.2, { step: "queue", kind: "follow_up", level: 3, replace: false }],
        [224.2, { step: "move_on", cutIn: false }],
        [232.2, { step: "move_on", cutIn: true }],
      ],
      end: 310,
    });
    const r = checkSession(s);
    expect(r.notes.find((x) => x.code === "partner_silent")?.text).toMatch(/silent for 7 s after you finished/);
    const steps = replayDecisions(s).steps.filter((x) => x.t > 236);
    // Two seconds into the answer it is taken as one: the partner has its next question when they stop.
    expect(steps[0]).toMatchObject({ step: "queue", kind: "question" });
    expect(steps[0].t).toBeGreaterThan(243.4);
    expect(steps[0].t).toBeLessThan(244.2);
    // And if the partner still says nothing, it is told to ask now: four seconds, not seven or more.
    expect(steps[1]).toMatchObject({ step: "pick_up" });
    expect(steps[1].t).toBeGreaterThan(250.4);
    expect(steps[1].t).toBeLessThan(251.4);
    expect(steps.length).toBe(2);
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

  it("an answer that starts before the partner's end is announced is still an answer, as in the session", () => {
    // The voice's end is announced 0.35 s after its last sound; the reply began 0.17 s after that sound.
    const s = session({ rounds: [["loosen", 10, 60]], ai: [[11, 14, 10, true]], user: [[14.17, 20, 12]], responses: [14.17], end: 80 });
    expect(replayDecisions(s).responses.map((r) => Math.round(r.onset * 100) / 100)).toEqual([14.17]);
    expect(checkSession(s).asRan).toEqual([]);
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
