import { planSession, type RoundId } from "@/lib/conductor/plan";
import type { LogEvent } from "@/lib/events/log";
import { DEFAULT_THRESHOLDS } from "@/lib/scoring/score";
import type { SessionResults, Snapshot } from "@/lib/session/controller";

/**
 * Hand-made session states for the screen gallery (/dev/screens): every state
 * of every screen, instantly, without running a ten-minute session. Used for
 * design review and for screenshots.
 */

const NOW = Date.UTC(2026, 11, 3, 14, 14, 0);
const EVENT = NOW + 16 * 60_000;

const settings: NonNullable<Snapshot["settings"]> = {
  mode: "presentation",
  lengthMin: 10,
  eventStartsAtMs: EVENT,
  voiceModel: "mock",
  voice: "marin",
  keyPoints: ["Status meetings repeat the dashboards", "The pilot cut meeting hours by 40%", "Approve a one-quarter rollout"],
  captions: true,
};

function view(index: number, progress: number, extra: Partial<NonNullable<Snapshot["view"]>> = {}, kind: { proof?: boolean; rest?: boolean } = {}): NonNullable<Snapshot["view"]> {
  const plan = planSession({ mode: "presentation", lengthMin: 10, eventStartsAtMs: EVENT, nowMs: NOW, ...kind });
  let t = 0;
  const rounds = plan.rounds.map((r) => {
    const s = { ...r, start: t, end: t + r.durationSec };
    t = s.end;
    return s;
  });
  const r = rounds[index];
  const now = r ? r.start + (r.end - r.start) * progress : 0;
  return {
    phase: "round",
    paused: false,
    index,
    rounds,
    round: r ?? null,
    roundProgress: progress,
    sessionRemainingSec: t - now,
    countdownSec: null,
    eventInSec: t - now + 180,
    plan,
    ...extra,
  } as NonNullable<Snapshot["view"]>;
}

const base: Snapshot = {
  stage: "session",
  settings,
  micLevel: 0,
  aiLevel: 0,
  caption: null,
  heardYou: true,
  voiceReady: true,
  userSpeaking: false,
  aiSpeaking: false,
  view: null,
  closingLine: null,
  notice: null,
  results: null,
  speed: null,
  dial: null,
  lastSprint: null,
  prompt: null,
  offerEnd: false,
  voiceNeeded: true,
  proof: null,
  micError: null,
  voiceError: null,
  voiceIdle: false,
  voiceGone: false,
  soundBlocked: false,
  planLabel: null,
  planChanged: false,
  planNotice: null,
};

/** A plausible ten-minute Interview: the pause before each answer shrinks as it goes. */
function results(over: Partial<SessionResults> = {}): SessionResults {
  const log: LogEvent[] = [];
  const starts: number[] = [];
  const rounds: [RoundId, number, number[]][] = [
    ["loosen", 0, [2.6, 2.2, 2.9, 2.0, 2.3, 1.9]],
    ["speed", 150_000, [1.6, 1.4, 1.5, 1.2, 1.3, 1.0, 1.1, 0.9]],
    ["game", 270_000, [1.4, 1.1, 1.2, 0.9, 1.0, 0.8, 0.7, 0.8]],
    ["lockin", 510_000, [0.7, 0.6, 0.6]],
  ];
  for (const [id, t0, secs] of rounds) {
    log.push({ t: t0, type: "note", data: { round: id } });
    secs.forEach((sec, i) => {
      log.push({ t: t0 + 8000 + i * 14000, type: "response_start", at: (t0 + 8000 + i * 14000) / 1000, data: { seconds: sec } });
      starts.push(sec);
    });
  }
  return {
    mode: "presentation",
    planKind: "full",
    plannedSec: 600,
    ranSec: 601.2,
    offsetSec: 1.2,
    beforeEventSec: 179,
    reason: "time",
    roundsRun: ["loosen", "speed", "game", "lockin"],
    responseStarts: starts,
    firstWords: [],
    interruptions: 2,
    yieldSec: [],
    startedAtMs: NOW,
    endedAtMs: NOW + 601_200,
    log,
    scorecard: {
      warmup: 74,
      gain: 12,
      sub: { speed: 78, flow: 71, recall: 63, opener: 88 },
      weights: { speed: 0.29, flow: 0.57, recall: 0.14, opener: 0 },
      medianResponseSec: 1.1,
      paceWpm: 148,
      answersScored: 11,
    },
    sprints: [{ category: "kitchen tools", count: 9, durationSec: 30 }],
    thresholds: DEFAULT_THRESHOLDS,
    bests: { warmup: 70, count: 2 },
    // Already started, so the score shows; "summary-saved" below has it still ahead.
    eventStartsAtMs: 1,
    keyPoints: [
      { point: "Status meetings repeat the dashboards", said: true },
      { point: "The pilot cut meeting hours by 40%", said: true },
      { point: "Approve a one-quarter rollout", said: false },
    ],
    keyPointsCheck: "checked",
    saveState: "saved",
    bankSource: "material",
    liveSec: 504,
    proof: null,
    kind: "warmup",
    sessionId: null,
    ...over,
  };
}

const Q = { kind: "question" as const, text: "What would you cut if the pilot had shown no change in meeting hours?", level: 4 };

/** `reviewed`: the scorecard opens with its measurements showing, as after a tap on Review. */
export const FIXTURES: Record<string, { title: string; snap: Snapshot; reviewed?: boolean }> = {
  "preflight-listening": { title: "Mic check: listening", snap: { ...base, stage: "preflight", heardYou: false, voiceReady: false, micLevel: 0.12 } },
  "preflight-ready": { title: "Mic check: ready", snap: { ...base, stage: "preflight", micLevel: 0.62, userSpeaking: true } },
  countdown: { title: "Countdown", snap: { ...base, stage: "countdown", view: view(-1, 0, { phase: "countdown", countdownSec: 2.4, sessionRemainingSec: null }) } },
  "live-loosen": { title: "Loosen up: the partner speaking, a wide gap", snap: { ...base, view: view(0, 0.3), aiSpeaking: true, aiLevel: 0.7, caption: "Nice to meet you. What are you getting ready for today?" } },
  "live-sprint": {
    title: "Speed: category sprint",
    snap: { ...base, view: view(1, 0.22), dial: 0.3, userSpeaking: true, micLevel: 0.7, speed: { kind: "sprint", category: "kitchen tools", endsAt: performance.now() / 1000 + 17, bursts: 6 } },
  },
  "live-question": {
    title: "Speed: quick question",
    snap: { ...base, view: view(1, 0.7), dial: 0.42, aiSpeaking: true, aiLevel: 0.6, lastSprint: { category: "kitchen tools", count: 9 }, speed: { kind: "question", text: "Sunrise or sunset?", asked: 3 } },
  },
  "live-game": { title: "Game speed: you answering, the gap closing", snap: { ...base, view: view(2, 0.42), dial: 0.62, userSpeaking: true, micLevel: 0.75, prompt: Q } },
  "live-sharp": { title: "Game speed: sharp, with the early-end offer", snap: { ...base, view: view(2, 0.8), dial: 0.97, userSpeaking: false, prompt: { ...Q, text: "Why roll this out now, and not a quarter from now?" }, offerEnd: true } },
  "live-lockin": { title: "Lock in", snap: { ...base, view: view(3, 0.4), dial: 0.85, userSpeaking: true, micLevel: 0.6 } },
  "live-reconnect": {
    title: "Game speed: the partner dropped and is reconnecting",
    // The question asked before the drop stays off screen until the voice is back.
    snap: { ...base, view: view(2, 0.5), dial: 0.5, voiceReady: false, prompt: Q, notice: "Your partner dropped out. Reconnecting…" },
  },
  "live-crowded": {
    title: "Game speed, crowded: long captions, sound blocked, a notice, the early-end offer",
    snap: {
      ...base,
      view: view(2, 0.8),
      dial: 0.95,
      prompt: { ...Q, text: "Why roll this out now, and not a quarter from now, when the dashboards are finished and the team has had time to adjust?" },
      caption: "That's a really good point about the dashboards. So tell me, if the operations team pushes back and says they need another quarter to adjust, what would you say to them, and what would you offer?",
      soundBlocked: true,
      offerEnd: true,
      notice: "Your partner dropped out. Reconnecting…",
    },
  },
  "live-paused": { title: "Paused", snap: { ...base, view: view(2, 0.3, { paused: true }), dial: 0.5, prompt: Q } },
  closing: { title: "Closing: the fields meet", snap: { ...base, stage: "closing", view: view(3, 1, { phase: "closing" }), dial: 0.9, aiSpeaking: true, aiLevel: 0.6, closingLine: "That's time. You're warmed up and ready. Go give a great talk." } },
  summary: { title: "The end of a warm-up: their points and a calm exit; the numbers wait for a tap", snap: { ...base, stage: "summary", view: view(3, 1), results: results() } },
  "summary-reviewed": { title: "Scorecard, reviewed: the score, the chart and which points were heard", reviewed: true, snap: { ...base, stage: "summary", view: view(3, 1), results: results() } },
  // The same warm-up with lower numbers: before a review the two screens must read the same.
  "summary-low": {
    title: "The end of a warm-up with lower numbers: the same screen until reviewed",
    snap: {
      ...base,
      stage: "summary",
      view: view(3, 1),
      results: results({
        scorecard: { warmup: 41, gain: -3, sub: { speed: 38, flow: 44, recall: 40, opener: 88 }, weights: { speed: 0.29, flow: 0.57, recall: 0.14, opener: 0 }, medianResponseSec: 2.9, paceWpm: 118, answersScored: 5 },
        sprints: [{ category: "kitchen tools", count: 5, durationSec: 30 }],
        keyPoints: [
          { point: "Status meetings repeat the dashboards", said: false },
          { point: "The pilot cut meeting hours by 40%", said: false },
          { point: "Approve a one-quarter rollout", said: true },
        ],
      }),
    },
  },
  "summary-unheard": {
    title: "The end of a warm-up where next to nothing reached the app from the microphone",
    snap: {
      ...base,
      stage: "summary",
      view: view(3, 1),
      results: results({
        log: [],
        responseStarts: [],
        sprints: [],
        scorecard: { warmup: null, gain: null, sub: { speed: null, flow: null, recall: null, opener: null }, weights: { speed: 0.29, flow: 0.57, recall: 0.14, opener: 0 }, medianResponseSec: null, paceWpm: null, answersScored: 0 },
        keyPoints: [],
        keyPointsCheck: "none",
      }),
    },
  },
  "summary-saved": { title: "The end of a warm-up before the event: the numbers saved for after it", snap: { ...base, stage: "summary", view: view(3, 1), results: results({ eventStartsAtMs: Date.UTC(2099, 0, 1) }) } },
  "summary-unscored": {
    title: "Scorecard: ended early, nothing in Game speed or Lock in measured",
    snap: {
      ...base,
      stage: "summary",
      view: view(3, 1),
      results: results({
        reason: "user_ended",
        ranSec: 288,
        offsetSec: -282,
        beforeEventSec: 471,
        log: results().log.filter((e) => e.t < 150_000),
        responseStarts: [2.6, 2.2, 2.9, 2.0, 2.3, 1.9],
        scorecard: { warmup: null, gain: null, sub: { speed: null, flow: null, recall: null, opener: null }, weights: { speed: 0, flow: 0, recall: 0, opener: 0 }, medianResponseSec: null, paceWpm: null, answersScored: 0 },
        sprints: [],
        // Ended before Lock in: the points are shown, not checked.
        keyPoints: [
          { point: "Status meetings repeat the dashboards", said: null },
          { point: "The pilot cut meeting hours by 40%", said: null },
          { point: "Approve a one-quarter rollout", said: null },
        ],
        keyPointsCheck: "none",
      }),
    },
  },
  "summary-lockin-only": {
    title: "Scorecard: Lock in only, a short rehearsal that went to plan",
    snap: {
      ...base,
      stage: "summary",
      view: view(0, 1),
      results: results({
        planKind: "lockin-only",
        plannedSec: 105,
        ranSec: 105,
        offsetSec: 0,
        beforeEventSec: 181,
        roundsRun: ["lockin"],
        responseStarts: [],
        log: [],
        sprints: [],
        scorecard: { warmup: null, gain: null, sub: { speed: null, flow: null, recall: null, opener: null }, weights: { speed: 0.5, flow: 0.2, recall: 0.3, opener: 0 }, medianResponseSec: null, paceWpm: null, answersScored: 0 },
        keyPoints: [
          { point: "Status meetings repeat the dashboards", said: true },
          { point: "Approve a one-quarter rollout", said: true },
        ],
      }),
    },
  },
  "summary-unmeasured": {
    title: "Scorecard, reviewed: fewer than three answers after the opening, so no score (and no blame)",
    reviewed: true,
    snap: {
      ...base,
      stage: "summary",
      view: view(3, 1),
      results: results({
        // Game speed began; one answer in it was measured.
        log: results().log.filter((e) => e.t < 290_000),
        scorecard: { warmup: null, gain: null, sub: { speed: null, flow: null, recall: 63, opener: null }, weights: { speed: 0.29, flow: 0.57, recall: 0.14, opener: 0 }, medianResponseSec: null, paceWpm: null, answersScored: 1 },
        eventStartsAtMs: null,
        beforeEventSec: null,
      }),
    },
  },
  "summary-extra": {
    title: "Scorecard, reviewed: two more minutes of speed round",
    reviewed: true,
    snap: {
      ...base,
      stage: "summary",
      view: view(0, 1),
      results: results({
        planKind: "extra",
        plannedSec: 120,
        ranSec: 120,
        roundsRun: ["speed"],
        log: results().log.filter((e) => e.t >= 150_000 && e.t < 270_000),
        sprints: [{ category: "things in a garden", count: 11, durationSec: 30 }],
        scorecard: { warmup: null, gain: null, sub: { speed: null, flow: null, recall: 73, opener: null }, weights: { speed: 0.29, flow: 0.57, recall: 0.14, opener: 0 }, medianResponseSec: null, paceWpm: null, answersScored: 0 },
        keyPoints: [],
        keyPointsCheck: "none",
        sessionId: null,
        saveState: "none",
        eventStartsAtMs: null,
        beforeEventSec: null,
      }),
    },
  },
  "summary-save-failed": {
    title: "Scorecard: this device couldn't store the session",
    snap: { ...base, stage: "summary", view: view(3, 1), results: results({ saveState: "failed" }) },
  },
  "summary-checking": {
    title: "Scorecard, reviewed: the key points still being checked",
    reviewed: true,
    snap: {
      ...base,
      stage: "summary",
      view: view(3, 1),
      results: results({ keyPoints: results().keyPoints.map((k) => ({ ...k, said: null })), keyPointsCheck: "checking" }),
    },
  },
  "summary-check-failed": {
    title: "Scorecard, reviewed: the key-point check couldn't be reached",
    reviewed: true,
    snap: {
      ...base,
      stage: "summary",
      view: view(3, 1),
      results: results({ keyPoints: results().keyPoints.map((k) => ({ ...k, said: null })), keyPointsCheck: "unavailable" }),
    },
  },
  "summary-too-late": {
    title: "Scorecard: the event came too close during the mic check, so no round ran",
    snap: {
      ...base,
      stage: "summary",
      view: null,
      results: results({
        planKind: "too-late",
        reason: "too_late",
        plannedSec: 0,
        ranSec: 0,
        offsetSec: 0,
        beforeEventSec: 57,
        roundsRun: [],
        responseStarts: [],
        log: [],
        sprints: [],
        startedAtMs: 0,
        scorecard: { warmup: null, gain: null, sub: { speed: null, flow: null, recall: null, opener: null }, weights: { speed: 0, flow: 0, recall: 0, opener: 0 }, medianResponseSec: null, paceWpm: null, answersScored: 0 },
        keyPoints: [
          { point: "Status meetings repeat the dashboards", said: null },
          { point: "Approve a one-quarter rollout", said: null },
        ],
        keyPointsCheck: "none",
      }),
    },
  },
  "summary-partial": {
    title: "Scorecard, reviewed: Recall not measured, so the score isn't compared with the best",
    reviewed: true,
    snap: {
      ...base,
      stage: "summary",
      view: view(3, 1),
      results: results({
        mode: "exam",
        sprints: [],
        scorecard: { warmup: 100, gain: null, sub: { speed: 100, flow: 100, recall: null, opener: null }, weights: { speed: 0.7, flow: 0.3, recall: 0, opener: 0 }, medianResponseSec: 1, paceWpm: 150, answersScored: 3 },
        bests: { warmup: 72, count: 3 },
      }),
    },
  },
  "live-check": { title: "Proof mode: number check, listening", snap: { ...base, view: view(0, 0.3, {}, { proof: true }), aiSpeaking: true, aiLevel: 0.6, proof: { which: "before", phase: "listen", trial: 1 } } },
  "live-check-answer": { title: "Proof mode: number check, answering", snap: { ...base, view: view(0, 0.5, {}, { proof: true }), userSpeaking: true, micLevel: 0.6, proof: { which: "before", phase: "answer", trial: 1 } } },
  "live-rest": { title: "Proof mode: rest session", snap: { ...base, view: view(1, 0.35, {}, { rest: true }) } },
  "summary-proof": { title: "Scorecard with the number check", snap: { ...base, stage: "summary", view: view(5, 1, {}, { proof: true }), results: results({ proof: { before: 4, after: 5 } }) } },
  "summary-rest": {
    title: "Rest session result",
    snap: {
      ...base,
      stage: "summary",
      view: view(2, 1, {}, { rest: true }),
      results: results({ kind: "rest", planKind: "rest", proof: { before: 4, after: 4 }, keyPoints: [], sprints: [], responseStarts: [], log: [], scorecard: { warmup: null, gain: null, sub: { speed: null, flow: null, recall: null, opener: null }, weights: { speed: 0.2, flow: 0.4, recall: 0.1, opener: 0.3 }, medianResponseSec: null, paceWpm: null, answersScored: 0 } }),
    },
  },
};
