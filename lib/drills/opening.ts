/**
 * The opening of a Game speed round, read from the session's sounds. One
 * definition for everything that speaks of "the opening": the scorecard's
 * length, which answers are scored (the opening and its continuations are
 * not), the numbers-file checker and the automated speaker's checks.
 *
 * It runs from their first speech after the partner asked for it to their last
 * before the partner's next real turn, or before a silence too long to be a
 * thinking pause. What extends it past a partner turn is evidence that they
 * were still giving it, never a target length they haven't reached:
 *
 * - They kept the floor: speech that began before the partner's turn ended and
 *   outlasted it (the partner spoke into a pause, or over them, and they went on).
 * - They talked through it: their speech covered most of the partner's turn.
 *   Nobody answers a question they spoke over, whoever stopped first.
 * - The session was paused in the middle of it and it was carried on.
 * - The partner's sound was an "mm-hm", which is nobody's turn.
 *
 * A completed short opening followed by a question and a reply is a short
 * opening and an answer. A reply too short to be an opening that has a target
 * length (a question back, a false start) is neither: the opening is what
 * comes after it. That holds once: someone whose next reply is short too is
 * answering briefly, and those replies are answers, not more false starts.
 * Pure; all times in one clock, in seconds.
 */

export interface Span {
  start: number;
  end: number;
}

/** A silence this long ends the opening: openings have thinking pauses, not this. */
export const OPENING_GAP_SEC = 5;
/** With a target length, anything shorter is a question back or a false start. */
export const MIN_TIMED_OPENING_SEC = 8;
/**
 * One short reply before the opening can be that. A second one means they are simply
 * answering briefly: no opening was given, the first reply stays left out as theirs, and
 * everything from the second on is an answer like any other.
 */
const FALSE_STARTS_MAX = 1;
/** Without one, a second of speech (or two words) is an opening line; less is a cough. */
const MIN_SPEECH_SEC = 1;
const MIN_WORDS = 2;
/** Speech that carries on within this is one stretch (a breath). */
const BREATH_SEC = 1;
/** They kept the floor if their speech began this long before the partner's turn ended... */
const OVERLAP_SEC = 0.1;
/** ...and ran at least this long from when both were sounding. */
const HOLD_SEC = 1;
/**
 * They talked through the partner's turn if the two sounded together this long and for this much
 * of the turn, even if the partner's last word outlasted theirs. Trailing off under the start of
 * a reply is shorter than this.
 */
const THROUGH_SEC = 2;
const THROUGH_SHARE = 2 / 3;
/** The voice starts asking a moment after the app hands it the ask; a sound just before is the same turn. */
const ASK_LEAD_SEC = 0.3;

export interface OpeningInput {
  /** When the app asked for the opening. */
  askedAt: number;
  /**
   * When the round was running: one stretch, or more when it was paused. `resume` says what the app
   * did after the pause before a stretch: carried the same opening on, asked for it again (they hadn't
   * begun), or asked something else.
   */
  active: readonly (Span & { resume?: "carry_on" | "asked_again" | "moved_on" })[];
  /** The user's speech, in order (word counts when known). */
  user: readonly (Span & { words?: number })[];
  /** The partner's sounds, in order: a turn to answer (`prompt`) or an "mm-hm". */
  partner: readonly (Span & { prompt: boolean })[];
  /** The opening has a target length (Interview, a talk): short replies before it aren't it. */
  timed: boolean;
}

/** A partner turn taken while the opening was still going. */
export interface Interruption {
  turn: Span;
  /** How far into the opening it began. */
  intoSec: number;
  /** Their silence before it; null when it began over them. */
  afterPauseSec: number | null;
}

export interface Opening {
  /** First speech to last, continuations included. */
  from: number;
  to: number;
  /** Its stretches: one, unless a partner turn or a pause sat in a silence inside it. */
  parts: Span[];
  /** How long they spoke for it: the parts' lengths (breaths included, interruptions and the pause not). */
  seconds: number;
  interruptions: Interruption[];
  /** Paused in the middle and carried on. */
  paused: boolean;
  /** What ended it. `pause`: paused mid-opening and not carried on. `round`: still going when the round ended. */
  endedBy: "partner" | "silence" | "pause" | "round";
  /** The partner turn that ended it, and their silence before it (null: it began over them). */
  closing: { turn: Span; afterPauseSec: number | null } | null;
}

export interface OpeningRead {
  /** When the partner finished asking for it (the last ask, if it asked again). */
  askedBy: number;
  /** Replies that weren't the opening: a question back, a false start. */
  falseStarts: Span[];
  opening: Opening | null;
}

/** Their speech as stretches: sounds a breath apart are one. */
function stretches(speech: readonly Span[]): Span[] {
  const out: Span[] = [];
  for (const s of speech) {
    const last = out[out.length - 1];
    if (last && s.start - last.end < BREATH_SEC) last.end = Math.max(last.end, s.end);
    else out.push({ start: s.start, end: s.end });
  }
  return out;
}

/** The stretch with which they kept the floor through a partner turn (outlasted it, or talked through it), if they did. */
function heldThrough(speech: readonly Span[], turn: Span): Span | null {
  return (
    stretches(speech).find((s) => {
      if (s.start >= turn.end - OVERLAP_SEC) return false;
      if (s.end > turn.end) return s.end - Math.max(s.start, turn.start) >= HOLD_SEC;
      const together = s.end - Math.max(s.start, turn.start);
      return together >= THROUGH_SEC && together >= THROUGH_SHARE * (turn.end - turn.start);
    }) ?? null
  );
}

const lastEndBefore = (speech: readonly Span[], t: number): number | null => {
  const before = speech.filter((s) => s.start < t);
  return before.length ? Math.max(...before.map((s) => s.end)) : null;
};

export function readOpening(i: OpeningInput): OpeningRead | null {
  const turns = i.partner.filter((p) => p.prompt);
  const falseStarts: Span[] = [];
  let askedBy: number | null = null;
  let parts: Span[] = [];
  let interruptions: Interruption[] = [];
  /** The open part's first speech, once they've begun. */
  let partFrom: number | null = null;
  let from: number | null = null;
  let paused = false;
  let done: { endedBy: Opening["endedBy"]; closing: Opening["closing"] } | null = null;

  const total = () => parts.reduce((a, p) => a + (p.end - p.start), 0);
  const wordsIn = (a: number, b: number) => i.user.filter((u) => u.start >= a - 0.05 && u.start < b).reduce((n, u) => n + (u.words ?? 0), 0);
  /** Enough to be the opening: its target's minimum, or a real line when it has none. */
  const enough = () => (i.timed ? total() >= MIN_TIMED_OPENING_SEC : total() >= MIN_SPEECH_SEC || (from !== null && wordsIn(from, parts[parts.length - 1]?.end ?? from) >= MIN_WORDS));
  /** Replies so far that were too short to be the opening (a cough or a stray sound doesn't count as one). */
  let shortReplies = 0;
  /** What they've said in this try is a reply, not a cough: a second of speech, or two words. */
  const aReply = () => parts.length > 0 && (total() >= MIN_SPEECH_SEC || (from !== null && wordsIn(from, parts[parts.length - 1].end) >= MIN_WORDS));
  /** A short reply after one that was already too short: an answer, and no opening to wait for. */
  const answeringBriefly = () => i.timed && shortReplies >= FALSE_STARTS_MAX && aReply();
  const startOver = (askEnd: number) => {
    if (aReply()) shortReplies++;
    if (parts.length) falseStarts.push({ start: parts[0].start, end: parts[parts.length - 1].end });
    parts = [];
    interruptions = [];
    partFrom = null;
    from = null;
    paused = false;
    askedBy = askEnd;
  };

  for (let k = 0; k < i.active.length && !done; k++) {
    const iv = i.active[k];
    const speech = i.user.filter((u) => u.end > iv.start && u.start < iv.end).map((u) => ({ start: Math.max(u.start, iv.start), end: Math.min(u.end, iv.end) }));
    let queue = turns.filter((p) => p.start >= iv.start - ASK_LEAD_SEC && p.start < iv.end);
    /** Speech before this isn't part of what's being read now. */
    let cursor = iv.start;
    const begun = parts.length > 0;
    if (k === 0 || (!begun && iv.resume === "asked_again")) {
      // Asked (or, after a pause before they began, asked again): the first turn here is the ask.
      const ask = k === 0 ? queue.find((p) => p.start >= i.askedAt - ASK_LEAD_SEC) : queue[0];
      if (!ask) continue;
      askedBy = ask.end;
      cursor = ask.end;
      queue = queue.filter((p) => p.start > ask.start);
    } else if (iv.resume === "carry_on") {
      // Carried on: the partner's welcome-back, if it comes before they go on, isn't the opening's end.
      paused = begun;
      const first = speech[0]?.start ?? Infinity;
      const welcome = queue.filter((p) => p.start < first);
      if (!begun && welcome.length) askedBy = welcome[welcome.length - 1].end;
      queue = queue.filter((p) => p.start >= first);
    } else if (begun) {
      done = { endedBy: "pause", closing: null };
      break;
    } else break;
    for (;;) {
      const p = queue[0];
      const limit = p ? p.start : iv.end;
      // Speech already under way when the ask ends counts from the ask's end.
      const heard = speech.filter((u) => u.end > cursor && u.start < limit).map((u) => ({ start: Math.max(u.start, cursor), end: u.end }));
      if (partFrom === null) {
        if (!heard.length) {
          if (!p) break;
          // The partner spoke again before they began: that turn asks for it now.
          if (!parts.length) askedBy = p.end;
          cursor = p.end;
          queue = queue.slice(1);
          continue;
        }
        partFrom = heard[0].start;
        from ??= partFrom;
      }
      // This part: first speech to last before a long silence, the partner's turn or the stretch's end.
      const mine = heard.filter((u) => u.start >= partFrom! - 1e-6);
      let end = Math.min(mine[0]?.end ?? partFrom, limit);
      let silent = false;
      for (const u of mine.slice(1)) {
        if (u.start - end > OPENING_GAP_SEC) {
          silent = true;
          break;
        }
        end = Math.min(Math.max(end, u.end), limit);
      }
      if (silent) {
        parts.push({ start: partFrom, end });
        partFrom = null;
        if (enough()) done = { endedBy: "silence", closing: null };
        else if (answeringBriefly()) return { askedBy: askedBy!, falseStarts, opening: null };
        else startOver(askedBy!);
        if (done) break;
        // Not an opening after all: what they say next may be.
        cursor = end + OPENING_GAP_SEC;
        continue;
      }
      if (!p) {
        // Still going when this stretch ended (a pause, or the round's end).
        parts.push({ start: partFrom, end });
        partFrom = null;
        break;
      }
      const quietFrom = lastEndBefore(speech, p.start);
      const afterPauseSec = quietFrom !== null && quietFrom <= p.start ? p.start - quietFrom : null;
      const held = heldThrough(speech, p);
      if (held) {
        interruptions.push({ turn: { start: p.start, end: p.end }, intoSec: p.start - from!, afterPauseSec });
        // It came in a silence: what they said before it and after it are two parts. Over them
        // (or in a breath): one.
        if (afterPauseSec !== null && held.start >= p.start) {
          parts.push({ start: partFrom, end });
          partFrom = Math.max(held.start, cursor);
          cursor = partFrom;
        }
        queue = queue.slice(1);
        continue;
      }
      parts.push({ start: partFrom, end });
      partFrom = null;
      if (enough()) {
        done = { endedBy: "partner", closing: { turn: { start: p.start, end: p.end }, afterPauseSec } };
        break;
      }
      // Too short again: they're answering briefly, and this was an answer.
      if (answeringBriefly()) return { askedBy: askedBy!, falseStarts, opening: null };
      // Too short to be it: the partner's reply asks for it again.
      startOver(p.end);
      cursor = p.end;
      queue = queue.slice(1);
    }
  }
  if (askedBy === null) return null;
  if (!done) {
    // The round ended with it still going (or never begun).
    if (parts.length && enough()) done = { endedBy: "round", closing: null };
    else {
      if (parts.length && !answeringBriefly()) falseStarts.push({ start: parts[0].start, end: parts[parts.length - 1].end });
      return { askedBy, falseStarts, opening: null };
    }
  }
  if (!parts.length || from === null) return { askedBy, falseStarts, opening: null };
  if (done.endedBy === "pause" && !enough()) return { askedBy, falseStarts: answeringBriefly() ? falseStarts : [...falseStarts, { start: parts[0].start, end: parts[parts.length - 1].end }], opening: null };
  return { askedBy, falseStarts, opening: { from, to: parts[parts.length - 1].end, parts, seconds: total(), interruptions, paused, endedBy: done.endedBy, closing: done.closing } };
}

/** Whether speech that began at `t` belongs to the opening: the opening itself, a continuation, or a false start before it. */
export function inOpening(read: OpeningRead | null, t: number, slack = 0.15): boolean {
  if (!read) return false;
  if (read.falseStarts.some((s) => t >= s.start - slack && t <= s.end + slack)) return true;
  const o = read.opening;
  return !!o && t >= o.from - slack && t <= o.to + slack;
}
