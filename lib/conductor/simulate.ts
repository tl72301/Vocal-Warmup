import { Conductor, type Effect } from "./conductor";
import type { LengthMin, Mode } from "./plan";

/**
 * A simulated session: the real conductor, a fake clock, and scripted user
 * and voice behaviour. Used to check that sessions end on time, and as a
 * regression test. Deterministic for a given scenario.
 */

export interface Scenario {
  name: string;
  mode: Mode;
  lengthMin: LengthMin;
  /** Seconds from "Warm up" to the event, or null for no event time. */
  eventLeadSec: number | null;
  preflightSec: number;
  seed: number;
  /** The user is talking when the closing line is due, for this long. */
  talkThroughEndSec?: number;
  /** The voice never says the closing line. */
  voiceIgnoresClosing?: boolean;
  /** Seconds (from the first round) to pause, and for how long. */
  pause?: { at: number; for: number };
  /** Seconds (from the first round) to skip the current round. */
  skipAt?: number;
  /** The device sleeps: the monotonic clock stops while wall time runs on. */
  sleep?: { at: number; for: number };
  /** The user taps End at this many seconds into the rounds. */
  endAt?: number;
}

export interface SimResult {
  scenario: Scenario;
  planKind: string;
  plannedSec: number;
  rounds: string[];
  roundsStarted: string[];
  /** Wall-clock seconds from the first round to the session end. */
  endedSec: number;
  /** endedSec minus the planned length; positive is late. */
  offsetSec: number;
  /** The end after any reschedule (a skip to Lock in finishes early). */
  scheduledSec: number;
  /** Seconds between the session end and the event (null with no event). */
  beforeEventSec: number | null;
  reason: string;
  closingSaidAtSec: number | null;
}

const T0_WALL = Date.UTC(2026, 10, 28, 14, 0, 0);
const DT = 0.05;

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function simulate(sc: Scenario): SimResult {
  const rand = rng(sc.seed);
  const event = sc.eventLeadSec === null ? null : T0_WALL + sc.eventLeadSec * 1000;
  const c = new Conductor({ mode: sc.mode, lengthMin: sc.lengthMin, eventStartsAtMs: event });
  let mono = 100; // monotonic seconds (arbitrary origin)
  let wall = T0_WALL;
  const step = (sec: number, monoRuns = true) => {
    wall += sec * 1000;
    if (monoRuns) mono += sec;
  };

  // The voice: a closing line starts after a short latency and lasts a few seconds.
  let aiSpeaking = false;
  let aiLastStart: number | null = null;
  let aiLastEnd: number | null = null;
  let aiPlan: { start: number; end: number } | null = null;
  // Ordinary conversation: the AI speaks in turns while the user is quiet.
  let nextAiTurn = mono + 1 + rand() * 2;

  const roundsStarted: string[] = [];
  let closingSaidAt: number | null = null;
  let roundsStartMono: number | null = null;
  let roundsStartWall = 0;
  let talkUntil: number | null = null;

  const apply = (effects: Effect[]) => {
    for (const e of effects) {
      if (e.type === "start_round") {
        roundsStarted.push(e.round.id + (e.resumed ? "(resumed)" : ""));
        if (e.first) {
          roundsStartMono = mono;
          roundsStartWall = wall;
        }
      }
      if (e.type === "say_closing") {
        closingSaidAt = mono;
        if (!sc.voiceIgnoresClosing) {
          const start = mono + 0.8 + rand() * 1.7;
          aiPlan = { start, end: start + 3 + rand() * 3 };
        }
      }
    }
  };

  apply(c.beginPreflight());
  step(sc.preflightSec);
  apply(c.startCountdown(mono));

  let userSpeaking = false;
  let userToggleAt = mono + 2;
  let paused = false;
  let skipped = false;
  let slept = false;
  let ended = false;

  for (let guard = 0; guard < 2_000_000 && !c.done; guard++) {
    const elapsed = roundsStartMono === null ? -1 : mono - roundsStartMono;

    // Scripted events.
    if (sc.pause && !paused && elapsed >= sc.pause.at) {
      paused = true;
      apply(c.pause(mono));
      for (let s = 0; s < sc.pause.for && !c.done; s += DT) {
        step(DT);
        apply(c.tick({ mono, wallMs: wall, userSpeaking: false, ai: { speaking: false, lastStart: aiLastStart, lastEnd: aiLastEnd } }));
      }
      apply(c.resume(mono));
    }
    if (sc.skipAt !== undefined && !skipped && elapsed >= sc.skipAt) {
      skipped = true;
      apply(c.skip(mono));
    }
    if (sc.sleep && !slept && elapsed >= sc.sleep.at) {
      slept = true;
      step(sc.sleep.for, false);
    }
    if (sc.endAt !== undefined && !ended && elapsed >= sc.endAt) {
      ended = true;
      apply(c.endNow(mono));
    }

    // The user: talks in bursts during rounds; may talk right through the end.
    if (c.phase === "closing" && sc.talkThroughEndSec && talkUntil === null) talkUntil = mono + sc.talkThroughEndSec;
    if (talkUntil !== null) userSpeaking = mono < talkUntil;
    else if (mono >= userToggleAt) {
      userSpeaking = !userSpeaking && !aiSpeaking;
      userToggleAt = mono + (userSpeaking ? 1 + rand() * 5 : 0.5 + rand() * 3);
    }

    // The voice.
    if (aiPlan) {
      if (!aiSpeaking && mono >= aiPlan.start && mono < aiPlan.end) {
        aiSpeaking = true;
        aiLastStart = aiPlan.start;
      }
      if (aiSpeaking && mono >= aiPlan.end) {
        aiSpeaking = false;
        aiLastEnd = aiPlan.end;
        aiPlan = null;
      }
    } else if (c.phase === "round" && !userSpeaking && mono >= nextAiTurn) {
      aiPlan = { start: mono, end: mono + 1 + rand() * 4 };
      nextAiTurn = aiPlan.end + 2 + rand() * 6;
    }

    apply(c.tick({ mono, wallMs: wall, userSpeaking, ai: { speaking: aiSpeaking, lastStart: aiLastStart, lastEnd: aiLastEnd } }));
    if (c.done) break;
    step(DT);
  }

  const fin = c.finished!;
  const plannedSec = c.plan?.totalSec ?? 0;
  const endedSec = (fin.wallMs - roundsStartWall) / 1000;
  return {
    scenario: sc,
    planKind: c.plan?.kind ?? "none",
    plannedSec,
    rounds: c.plan?.rounds.map((r) => `${r.id}:${r.durationSec}`) ?? [],
    roundsStarted,
    endedSec,
    offsetSec: endedSec - plannedSec,
    /** The end after any reschedule (a skip to Lock in finishes early): what "on time" means for this session. */
    scheduledSec: plannedSec - (c.originalEndAt - c.endAt),
    beforeEventSec: event === null ? null : (event - fin.wallMs) / 1000,
    reason: fin.reason,
    closingSaidAtSec: closingSaidAt === null || roundsStartMono === null ? null : closingSaidAt - roundsStartMono,
  };
}

/** The 20 sessions that must end on time. */
export const GATE_SCENARIOS: Scenario[] = [
  { name: "Interview 10, event in 20 min", mode: "interview", lengthMin: 10, eventLeadSec: 20 * 60, preflightSec: 12, seed: 1 },
  { name: "Exam 10, event in 15 min", mode: "exam", lengthMin: 10, eventLeadSec: 15 * 60, preflightSec: 9, seed: 2 },
  { name: "Presentation 10, no event time", mode: "presentation", lengthMin: 10, eventLeadSec: null, preflightSec: 15, seed: 3 },
  { name: "Quick, event in 9 min", mode: "quick", lengthMin: 5, eventLeadSec: 9 * 60, preflightSec: 8, seed: 4 },
  { name: "Interview 15, event in 25 min", mode: "interview", lengthMin: 15, eventLeadSec: 25 * 60, preflightSec: 20, seed: 5 },
  { name: "Exam 5, event in 30 min", mode: "exam", lengthMin: 5, eventLeadSec: 30 * 60, preflightSec: 10, seed: 6 },
  { name: "Presentation 15, only 14 min left (shrinks)", mode: "presentation", lengthMin: 15, eventLeadSec: 14 * 60, preflightSec: 11, seed: 7 },
  { name: "Interview 10, only 11 min left (shrinks)", mode: "interview", lengthMin: 10, eventLeadSec: 11 * 60, preflightSec: 14, seed: 8 },
  { name: "Exam 10, 6 min left (Lock in only)", mode: "exam", lengthMin: 10, eventLeadSec: 6 * 60, preflightSec: 10, seed: 9 },
  { name: "Quick, user talks 15 s through the end", mode: "quick", lengthMin: 5, eventLeadSec: 12 * 60, preflightSec: 9, seed: 10, talkThroughEndSec: 15 },
  { name: "Interview 10, user talks 6 s through the end", mode: "interview", lengthMin: 10, eventLeadSec: 18 * 60, preflightSec: 10, seed: 11, talkThroughEndSec: 6 },
  { name: "Exam 10, voice ignores the closing line", mode: "exam", lengthMin: 10, eventLeadSec: 16 * 60, preflightSec: 12, seed: 12, voiceIgnoresClosing: true },
  { name: "Presentation 10, paused 90 s mid-session", mode: "presentation", lengthMin: 10, eventLeadSec: 20 * 60, preflightSec: 10, seed: 13, pause: { at: 200, for: 90 } },
  { name: "Interview 15, paused 45 s in Loosen up", mode: "interview", lengthMin: 15, eventLeadSec: 22 * 60, preflightSec: 10, seed: 14, pause: { at: 40, for: 45 } },
  { name: "Exam 10, skips the Speed round", mode: "exam", lengthMin: 10, eventLeadSec: 20 * 60, preflightSec: 10, seed: 15, skipAt: 150 },
  { name: "Quick, phone sleeps 40 s", mode: "quick", lengthMin: 5, eventLeadSec: 10 * 60, preflightSec: 10, seed: 16, sleep: { at: 120, for: 40 } },
  { name: "Interview 10, phone sleeps 30 s in Game speed", mode: "interview", lengthMin: 10, eventLeadSec: 14 * 60, preflightSec: 10, seed: 17, sleep: { at: 400, for: 30 } },
  { name: "Presentation 5, long pre-flight", mode: "presentation", lengthMin: 5, eventLeadSec: 10 * 60, preflightSec: 90, seed: 18 },
  { name: "Exam 15, pause + skip + talking through the end", mode: "exam", lengthMin: 15, eventLeadSec: 30 * 60, preflightSec: 10, seed: 19, pause: { at: 300, for: 60 }, skipAt: 500, talkThroughEndSec: 20 },
  { name: "Interview 10, event in 13 min 10 s (exactly 10 min left)", mode: "interview", lengthMin: 10, eventLeadSec: 13 * 60 + 10 + 3, preflightSec: 10, seed: 20 },
];
