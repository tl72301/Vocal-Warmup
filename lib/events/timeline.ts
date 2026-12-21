import type { LogEvent } from "@/lib/events/log";
import { joinTranscript } from "@/lib/scoring/backchannel";

/** Event fields that are labels, not content: safe to export. Everything else that's text is dropped. */
const LABELS = new Set(["round", "step", "kind", "why", "action", "code", "handover", "advance", "next", "which", "bank", "reason", "finished", "category", "model", "sound", "live", "eagerness", "set", "cue"]);

/**
 * The session's timeline as numbers and labels only: when each round, answer,
 * AI sound and question happened, never what anyone said or the questions'
 * text. Transcript pieces keep only their word count. For diagnosing a real
 * session without its words, and what the session's sounds are read from
 * (lib/check/session.ts), on the device and in an exported file alike.
 */
export function timelineOf(log: readonly LogEvent[]) {
  return log.map((e) => {
    const data: Record<string, number | boolean | string> = {};
    for (const [k, v] of Object.entries(e.data ?? {})) {
      if (typeof v === "number" || typeof v === "boolean") data[k] = v;
      else if (typeof v === "string" && LABELS.has(k) && v.length <= 40) data[k] = v;
    }
    if (e.type === "user_transcript" && typeof e.data?.text === "string") data.words = joinTranscript([e.data.text]).split(" ").filter(Boolean).length;
    return { t: Math.round(e.t) / 1000, type: e.type as string, ...(e.at !== undefined ? { at: Math.round(e.at * 1000) / 1000 } : {}), ...(Object.keys(data).length ? { data } : {}) };
  });
}
