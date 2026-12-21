import { inOpening } from "@/lib/drills/opening";
import type { Finding } from "./findings";
import { factsOf, openingsOf, turnsOf, type ExportedSession, type Span } from "./session";

/**
 * A session judged against what was really said. The automated speaker
 * (tests/robot/speaker.js) knows what a session's own sounds can't tell: when
 * its scripted opening began and ended, and which silences inside it were its
 * own pauses. With that, a protected opening is checked the strict way:
 *
 * - a real partner turn inside the scripted opening (in one of its pauses, or
 *   over it) is a turn the partner should not have taken;
 * - partner sound over the speaker's own speech is competing speech;
 * - the session must have read the whole scripted opening as the opening, with
 *   no scored answer inside it (a continuation taken for a new answer is lost).
 *
 * A partner turn after a short opening that was really finished is a follow-up,
 * and none of this applies to it. Pure; the speaker's times are page seconds,
 * placed on the session's clock by the round changes both logs saw.
 */

export interface SpeakerEvent {
  t: number;
  what: string;
  round?: string;
  why?: string;
  name?: string;
  id?: number;
}

/** The speaker's opening as it really was: every clip it played for it, on the session's clock. */
export interface ScriptedOpening {
  from: number;
  to: number;
  clips: Span[];
  /** The speaker logged each clip. Older logs only say when the line began and ended: its pauses are unknown. */
  detailed: boolean;
}

/** Partner sound over the speaker's speech for this long is two people talking at once. */
const COMPETING_SEC = 1;
/** A sound this close to the opening's first or last word is the ask before it or the reply after it. */
const EDGE_SEC = 0.3;
/** How far the session's reading of the opening may be from the script (detector lag, a clipped last word). */
const SAME_SEC = 1.5;

/** Seconds to take from a speaker time to get session time: both logs saw the same round changes. */
function offsetOf(s: ExportedSession, speaker: readonly SpeakerEvent[]): number | null {
  const diffs: number[] = [];
  const seen = new Set<string>();
  for (const e of speaker) {
    if (e.what !== "round" || !e.round || seen.has(e.round)) continue;
    seen.add(e.round);
    const note = s.timeline.find((x) => x.type === "note" && x.data?.round === e.round && x.data?.resumed !== true);
    if (note) diffs.push(e.t - note.t);
  }
  if (!diffs.length) return null;
  diffs.sort((a, b) => a - b);
  return diffs[diffs.length >> 1];
}

export function scriptedOpening(s: ExportedSession, speaker: readonly SpeakerEvent[]): ScriptedOpening | null {
  const offset = offsetOf(s, speaker);
  const start = speaker.findIndex((e) => e.what === "say" && e.why === "opening");
  if (offset === null || start < 0) return null;
  const clips: Span[] = [];
  let open: number | null = null;
  let ended: number | null = null;
  for (const e of speaker.slice(start + 1)) {
    if (e.what === "clip") open = e.t;
    else if (e.what === "clipEnd" && open !== null) {
      clips.push({ start: open - offset, end: e.t - offset });
      open = null;
    } else if (e.what === "done" || e.what === "stop" || e.what === "say") {
      ended = e.t;
      break;
    }
  }
  if (clips.length) return { from: clips[0].start, to: clips[clips.length - 1].end, clips, detailed: true };
  if (ended === null) return null;
  const whole = { start: speaker[start].t - offset, end: ended - offset };
  return { from: whole.start, to: whole.end, clips: [whole], detailed: false };
}

/**
 * The protected-opening findings for one session and its speaker's log. Every
 * finding is a problem: whoever runs the check decides which ones the partner
 * under test is built to cause (the messy test partner speaks into pauses on purpose).
 */
export function openingTruth(s: ExportedSession, speaker: readonly SpeakerEvent[]): { scripted: ScriptedOpening | null; findings: Finding[] } {
  const scripted = scriptedOpening(s, speaker);
  if (!scripted) return { scripted, findings: [] };
  const f = factsOf(s);
  const out: Finding[] = [];
  const at = (t: number) => `${(t - scripted.from).toFixed(1)} s into the scripted opening`;
  // 1. Real partner turns inside it.
  for (const p of turnsOf(f).filter((x) => x.prompt && x.start > scripted.from + EDGE_SEC && x.start < scripted.to - EDGE_SEC)) {
    const speaking = scripted.clips.some((c) => p.start >= c.start && p.start < c.end);
    const pauseFrom = Math.max(...scripted.clips.filter((c) => c.end <= p.start).map((c) => c.end));
    const how = !scripted.detailed ? "before the speaker had finished it" : speaking ? "over the speaker" : `${(p.start - pauseFrom).toFixed(1)} s into one of its pauses`;
    out.push({ severity: "problem", code: "early_partner_turn", t: p.start, text: `The partner took a turn of ${(p.end - p.start).toFixed(1)} s, ${at(p.start)} (${how}).` });
  }
  // 2. Partner sound over the speaker's own speech.
  let over = 0;
  let first: number | null = null;
  for (const a of f.ai)
    for (const c of scripted.clips) {
      const both = Math.min(a.end, c.end) - Math.max(a.start, c.start);
      if (both > 0) {
        over += both;
        first ??= Math.max(a.start, c.start);
      }
    }
  if (scripted.detailed && over >= COMPETING_SEC && first !== null) out.push({ severity: "problem", code: "competing_speech", t: first, text: `The partner and the speaker talked at once for ${over.toFixed(1)} s during the scripted opening (first ${at(first)}).` });
  // 3. The session read all of it as the opening, and scored none of it.
  const read = openingsOf(s.timeline, f, s.mode).find((x) => x.round.start <= scripted.from && scripted.from < x.until)?.read ?? null;
  const o = read?.opening ?? null;
  const lastClip = scripted.clips[scripted.clips.length - 1];
  if (!o) out.push({ severity: "problem", code: "lost_continuation", t: scripted.from, text: "The session read no opening where the speaker gave one." });
  else if (o.to < (scripted.detailed ? lastClip.start + EDGE_SEC : scripted.to - SAME_SEC) || o.from > scripted.from + SAME_SEC)
    out.push({
      severity: "problem",
      code: "lost_continuation",
      t: o.to,
      text: `The session took the opening to run ${(o.from - scripted.from).toFixed(1)}–${(o.to - scripted.from).toFixed(1)} s of a scripted ${(scripted.to - scripted.from).toFixed(1)} s: the rest was taken for something else.`,
    });
  const scored = s.timeline.filter((e) => e.type === "response_start" && e.at !== undefined).map((e) => f.sessionTime(e.at!)).filter((t) => t > scripted.from + SAME_SEC && t < scripted.to - EDGE_SEC && !inOpening(read, t));
  if (scored.length) out.push({ severity: "problem", code: "lost_continuation", t: scored[0], text: `An answer was measured ${at(scored[0])}, as if the speaker were answering a new question.` });
  return { scripted, findings: out };
}
