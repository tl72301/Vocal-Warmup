import { timelineOf } from "@/lib/events/timeline";
import { answersFromLog, scoreInputFromLog } from "@/lib/scoring/from-log";
import { scoreSession } from "@/lib/scoring/score";
import { sessionsFor } from "./db";

export { timelineOf };

/**
 * "Download my numbers": every stored session as numbers only (timings, word
 * counts, pauses, sprint counts, scores, and a timeline of labels and times).
 * No transcript text, material or question text leaves this function. Used for calibration (scripts/calibrate.mjs) and for the user's
 * own records; the file is saved on the device, never uploaded.
 */
export async function exportNumbers(): Promise<string> {
  const sessions = await sessionsFor();
  const out = sessions.map((s) => ({
    mode: s.mode,
    lengthMin: s.lengthMin,
    startedAt: new Date(s.startedAt).toISOString(),
    plannedSec: s.plannedSec,
    ranSec: Math.round(s.ranSec * 10) / 10,
    reason: s.reason,
    answers: answersFromLog(s.log, s.thresholds, s.mode),
    // The same session scored by today's code (the stored scorecard is what was shown at the time).
    rescored: scoreSession(scoreInputFromLog(s.mode, s.log, s.thresholds)),
    timeline: timelineOf(s.log),
    sprints: s.sprints,
    scorecard: s.scorecard,
    thresholds: s.thresholds,
    kind: s.kind ?? "warmup",
    proof: s.proof ?? null,
  }));
  return JSON.stringify({ app: "vocal-warmup", kind: "numbers-only export", exportedAt: new Date().toISOString(), sessions: out }, null, 2);
}

export async function downloadNumbers(): Promise<void> {
  const blob = new Blob([await exportNumbers()], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `vocal-warmup-numbers-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
