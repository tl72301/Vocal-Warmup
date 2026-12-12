/**
 * Session planning: which rounds run, for how long, and when the session must
 * end. Pure functions; times in seconds unless named *Ms.
 *
 * Modes and session design:
 * - Four rounds, split per mode; 5, 10 (default) or 15 minutes in every mode.
 * - Other lengths scale every round in proportion, rounded to 15 s.
 * - Every session ends 3 minutes before the user's event. Short on time, rounds
 *   shrink in proportion down to 5 minutes; below that, Lock in only.
 */

export type Mode = "interview" | "exam" | "presentation" | "quick";
/** The four rounds every warm-up has. */
export type CoreRound = "loosen" | "speed" | "game" | "lockin";
/** Proof mode adds a number check before and after; a rest session puts quiet time between two checks. */
export type RoundId = CoreRound | "check1" | "check2" | "rest";
export type LengthMin = 5 | 10 | 15;

export const MODES: { id: Mode; name: string; event: string }[] = [
  { id: "presentation", name: "Presentation", event: "talk" },
  { id: "exam", name: "Exam", event: "exam" },
  { id: "interview", name: "Interview", event: "interview" },
  // "quick" is the general mode: anything that needs your brain and your voice, at 5, 10 or 15 minutes.
  { id: "quick", name: "Something else", event: "event" },
];

export const ROUND_NAMES: Record<RoundId, string> = {
  loosen: "Loosen up",
  speed: "Speed",
  game: "Game speed",
  lockin: "Lock in",
  check1: "Check",
  check2: "Check",
  rest: "Rest",
};

export const ROUND_ORDER: CoreRound[] = ["loosen", "speed", "game", "lockin"];

/** Rounds run by code, with no live voice: the Speed drills, the number checks, the rest. */
export const isByCode = (id: RoundId): boolean => id === "speed" || id === "check1" || id === "check2" || id === "rest";
export const isCheck = (id: RoundId): boolean => id === "check1" || id === "check2";

/** A proof-mode number check lasts this long (a 60-second check). */
export const CHECK_ROUND_SEC = 60;
/** The shortest rest worth comparing against. */
export const MIN_REST_SEC = 120;

/** Round lengths in seconds at the mode's base length. */
export const BASE_SPLITS: Record<Mode, Record<CoreRound, number>> = {
  interview: { loosen: 150, speed: 120, game: 240, lockin: 90 },
  exam: { loosen: 120, speed: 180, game: 210, lockin: 90 },
  presentation: { loosen: 150, speed: 90, game: 270, lockin: 90 },
  quick: { loosen: 60, speed: 90, game: 105, lockin: 45 },
};

export const STEP_SEC = 15;
export const END_BEFORE_EVENT_SEC = 180;
export const MIN_FULL_SESSION_SEC = 300;
/** Lock-in-only sessions run between these lengths. */
export const LOCKIN_ONLY_MIN_SEC = 30;
export const LOCKIN_ONLY_MAX_SEC = 120;

export interface PlannedRound {
  id: RoundId;
  name: string;
  durationSec: number;
}

export type PlanKind = "full" | "shrunk" | "lockin-only" | "extra" | "rest" | "too-late";

export interface SessionPlan {
  mode: Mode;
  kind: PlanKind;
  /** What the user asked for, seconds. */
  requestedSec: number;
  /** What will run, seconds (sum of rounds). */
  totalSec: number;
  rounds: PlannedRound[];
  /** Wall-clock time the session must end by (epoch ms). */
  endsAtMs: number;
  /** The user's event start, if given (epoch ms). */
  eventStartsAtMs: number | null;
  /** Whether the plan includes proof mode's two number checks. */
  proof?: boolean;
}

export interface PlanRequest {
  mode: Mode;
  lengthMin: LengthMin;
  /** Event start, epoch ms, or null when the user gave no time. */
  eventStartsAtMs: number | null;
  /** When the rounds begin, epoch ms. */
  nowMs: number;
  /** Run just this round (the scorecard's "two more minutes of speed round"). */
  only?: { round: RoundId; sec: number };
  /** Proof mode: a number check before round 1 and again after Lock in. */
  proof?: boolean;
  /** A rest session: the same two checks with quiet time between (the fair comparison). */
  rest?: boolean;
}

/** An extra round shorter than this is not worth starting. */
export const MIN_EXTRA_SEC = 60;

export function requestedSeconds(_mode: Mode, lengthMin: LengthMin): number {
  return lengthMin * 60;
}

/**
 * Scale the mode's split to `totalSec`, keeping proportions and landing on
 * 15-second steps that add up exactly (largest-remainder rounding).
 */
export function scaleRounds(mode: Mode, totalSec: number): PlannedRound[] {
  const base = BASE_SPLITS[mode];
  const baseTotal = ROUND_ORDER.reduce((a, id) => a + base[id], 0);
  const units = Math.floor(totalSec / STEP_SEC);
  const raw = ROUND_ORDER.map((id) => (base[id] * units) / baseTotal);
  const floors = raw.map((r) => Math.max(1, Math.floor(r)));
  let left = units - floors.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => ({ i, rem: r - Math.floor(r) })).sort((a, b) => b.rem - a.rem || a.i - b.i);
  for (let k = 0; left > 0; k = (k + 1) % order.length, left--) floors[order[k].i]++;
  // Floors of 1 can overshoot on tiny totals; take back from the largest rounds.
  while (left < 0) {
    const i = floors.indexOf(Math.max(...floors));
    floors[i]--;
    left++;
  }
  return ROUND_ORDER.map((id, i) => ({ id, name: ROUND_NAMES[id], durationSec: floors[i] * STEP_SEC }));
}

const check = (id: "check1" | "check2"): PlannedRound => ({ id, name: ROUND_NAMES[id], durationSec: CHECK_ROUND_SEC });

/**
 * The plan. With proof mode the two checks are part of the session, so the
 * session is two minutes longer and still ends 3 minutes before the event;
 * when there isn't room for them, the warm-up runs without them.
 */
export function planSession(req: PlanRequest): SessionPlan {
  const checks = 2 * CHECK_ROUND_SEC;
  if (req.rest && !req.only) {
    const requestedSec = requestedSeconds(req.mode, req.lengthMin) + checks;
    const base = { mode: req.mode, requestedSec, eventStartsAtMs: req.eventStartsAtMs, proof: true };
    const available = req.eventStartsAtMs === null ? Infinity : Math.floor((req.eventStartsAtMs - END_BEFORE_EVENT_SEC * 1000 - req.nowMs) / 1000 / STEP_SEC) * STEP_SEC;
    const total = Math.min(requestedSec, available);
    if (total - checks < MIN_REST_SEC) return { ...base, kind: "too-late", totalSec: 0, rounds: [], endsAtMs: req.nowMs, proof: false };
    return { ...base, kind: "rest", totalSec: total, rounds: [check("check1"), { id: "rest", name: ROUND_NAMES.rest, durationSec: total - checks }, check("check2")], endsAtMs: req.nowMs + total * 1000 };
  }
  if (req.proof && !req.only) {
    // Plan the warm-up as if the event were two minutes sooner, then put a check on each side.
    const core = planCore({ ...req, eventStartsAtMs: req.eventStartsAtMs === null ? null : req.eventStartsAtMs - checks * 1000 });
    if (core.kind === "full" || core.kind === "shrunk") {
      return { ...core, eventStartsAtMs: req.eventStartsAtMs, requestedSec: core.requestedSec + checks, totalSec: core.totalSec + checks, rounds: [check("check1"), ...core.rounds, check("check2")], endsAtMs: core.endsAtMs + checks * 1000, proof: true };
    }
  }
  return planCore(req);
}

function planCore(req: PlanRequest): SessionPlan {
  const requestedSec = req.only ? req.only.sec : requestedSeconds(req.mode, req.lengthMin);
  const event = req.eventStartsAtMs;
  const base = { mode: req.mode, requestedSec, eventStartsAtMs: event };

  if (req.only) {
    const available = event === null ? Infinity : Math.floor((event - END_BEFORE_EVENT_SEC * 1000 - req.nowMs) / 1000 / STEP_SEC) * STEP_SEC;
    const sec = Math.min(req.only.sec, available);
    if (sec < MIN_EXTRA_SEC) return { ...base, kind: "too-late", totalSec: 0, rounds: [], endsAtMs: req.nowMs };
    return {
      ...base,
      kind: "extra",
      totalSec: sec,
      rounds: [{ id: req.only.round, name: ROUND_NAMES[req.only.round], durationSec: sec }],
      endsAtMs: req.nowMs + sec * 1000,
    };
  }

  if (event === null) {
    return { ...base, kind: "full", totalSec: requestedSec, rounds: scaleRounds(req.mode, requestedSec), endsAtMs: req.nowMs + requestedSec * 1000 };
  }

  const latestEndMs = event - END_BEFORE_EVENT_SEC * 1000;
  const availableSec = Math.floor((latestEndMs - req.nowMs) / 1000);
  const stepped = Math.floor(availableSec / STEP_SEC) * STEP_SEC;

  if (availableSec >= requestedSec) {
    return { ...base, kind: "full", totalSec: requestedSec, rounds: scaleRounds(req.mode, requestedSec), endsAtMs: req.nowMs + requestedSec * 1000 };
  }
  if (stepped >= MIN_FULL_SESSION_SEC) {
    return { ...base, kind: "shrunk", totalSec: stepped, rounds: scaleRounds(req.mode, stepped), endsAtMs: req.nowMs + stepped * 1000 };
  }
  if (stepped >= LOCKIN_ONLY_MIN_SEC) {
    const sec = Math.min(stepped, LOCKIN_ONLY_MAX_SEC);
    return {
      ...base,
      kind: "lockin-only",
      totalSec: sec,
      rounds: [{ id: "lockin", name: ROUND_NAMES.lockin, durationSec: sec }],
      endsAtMs: req.nowMs + sec * 1000,
    };
  }
  return { ...base, kind: "too-late", totalSec: 0, rounds: [], endsAtMs: req.nowMs };
}

const mmss = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.round(sec % 60)).padStart(2, "0")}`;

/**
 * The plan in a few words, as Home, the mic check and the calendar show it: what will run
 * if it starts now, never the length that was asked for when that no longer fits.
 */
export function planHeading(plan: SessionPlan): string {
  switch (plan.kind) {
    case "too-late":
      return "No time for a warm-up";
    case "lockin-only":
      return `Lock in only · ${mmss(plan.totalSec)}`;
    case "rest":
      return `Rest session · ${mmss(plan.totalSec)}`;
    case "extra":
      return `${ROUND_NAMES[plan.rounds[0]?.id ?? "speed"]} · ${mmss(plan.totalSec)}`;
    default: {
      const len = plan.totalSec % 60 === 0 ? `${plan.totalSec / 60}-minute` : mmss(plan.totalSec);
      return `Your ${len} warm-up${plan.proof ? ", with two number checks" : ""}`;
    }
  }
}

/**
 * Whether two plans run the same rounds. A plan that is short on time loses 15 s steps as the
 * clock moves: that is the same plan, a little shorter, not a different one to stop and tell
 * the user about. Lock in only, too late, or a round dropped is different.
 */
export function sameRounds(a: SessionPlan, b: SessionPlan): boolean {
  return a.kind === b.kind && !!a.proof === !!b.proof && a.rounds.map((r) => r.id).join() === b.rounds.map((r) => r.id).join();
}

/**
 * Whether `now` is less than `before` was: nothing at all, fewer rounds, or a shorter kind of
 * plan. A plan that got longer (the mic check took less time than Start allowed for) is not.
 */
export function lessThan(now: SessionPlan, before: SessionPlan): boolean {
  if (sameRounds(now, before)) return false;
  if (now.kind === "too-late") return true;
  return now.rounds.length < before.rounds.length || now.totalSec < before.totalSec;
}

/** Whether the plan can end with a Warm-up score: only a plan with Game speed can. */
export function promisesScore(plan: SessionPlan): boolean {
  return plan.rounds.some((r) => r.id === "game");
}

/**
 * The event time from an "HH:MM" field. Earlier than now means it already
 * passed today (we do not guess tomorrow: Vocal Warmup is for the next hour).
 */
export function eventTimeToday(hhmm: string, nowMs: number): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!m) return null;
  const d = new Date(nowMs);
  d.setHours(Number(m[1]), Number(m[2]), 0, 0);
  return d.getTime();
}

/**
 * Roughly how many seconds of live voice a plan uses (for the daily cap): the
 * whole session, minus a Speed round long enough for the voice to step out
 * (the conductor releases it then and reconnects 10 s before the next round),
 * plus a few seconds before round one.
 */
export function estimateLiveSec(plan: SessionPlan): number {
  if (plan.kind === "too-late" || plan.kind === "extra" || plan.kind === "rest") return 0;
  // The voice joins a few seconds before the first round it speaks in.
  let sec = plan.rounds[0] && isByCode(plan.rounds[0].id) ? 0 : 13;
  plan.rounds.forEach((r, i) => {
    if (!isByCode(r.id)) sec += r.durationSec;
    else if (plan.rounds[i + 1] && !isByCode(plan.rounds[i + 1].id)) sec += r.durationSec > 30 ? 10 : r.durationSec;
  });
  return sec;
}
