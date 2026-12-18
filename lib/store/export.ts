import type { LogEvent } from "@/lib/events/log";
import { joinTranscript } from "@/lib/scoring/backchannel";
import { answersFromLog, scoreInputFromLog } from "@/lib/scoring/from-log";
import { scoreSession } from "@/lib/scoring/score";
import { sessionsFor } from "./db";

/** Event fields that are labels, not content: safe to export. Everything else that's text is dropped. */
const LABELS = new Set(["round", "step", "kind", "why", "action", "code", "handover", "advance", "next", "which", "bank", "reason", "finished", "category", "model", "sound", "live", "eagerness"]);

/**
 * The session's timeline as numbers and labels only: when each round, answer,
 * AI sound and question happened, never what anyone said or the questions'
 * text. Transcript pieces keep only their word count. For diagnosing a real
 * session without its words.
 */
export function timelineOf(log: LogEvent[]) {
  return log.map((e) => {
    const data: Record<string, number | boolean | string> = {};
    for (const [k, v] of Object.entries(e.data ?? {})) {
      if (typeof v === "number" || typeof v === "boolean") data[k] = v;
      else if (typeof v === "string" && LABELS.has(k) && v.length <= 40) data[k] = v;
    }
    if (e.type === "user_transcript" && typeof e.data?.text === "string") data.words = joinTranscript([e.data.text]).split(" ").filter(Boolean).length;
    return { t: Math.round(e.t) / 1000, type: e.type, ...(e.at !== undefined ? { at: Math.round(e.at * 1000) / 1000 } : {}), ...(Object.keys(data).length ? { data } : {}) };
  });
}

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
    answers: answersFromLog(s.log, s.thresholds),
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
