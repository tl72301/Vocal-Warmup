import type { CoreRound, Mode, RoundId } from "@/lib/conductor/plan";
import type { Prompt } from "@/lib/game/game-speed";
import { SET_LABEL, type QuestionSet } from "@/lib/plan/cue";
import type { Eagerness } from "@/lib/voice/types";

/**
 * What the voice is told at each round change (sent with
 * session.instructions.append, ≤500 tokens each), and the fixed closing lines.
 *
 * Rules that hold everywhere (also in the session persona): friendly and
 * cooperative, never competitive; the voice never grades answers and never says
 * a score, count or time. Round headers are for the model's context only; it is
 * asked not to say round numbers.
 *
 * The Speed round runs by code (lib/drills/speed-round.ts) and Game speed is
 * driven by code too (lib/game/game-speed.ts): the app picks every question
 * and hands it over with the lines below.
 */

const EVENT: Record<Mode, string> = {
  interview: "interview",
  exam: "exam",
  presentation: "talk",
  quick: "big moment",
};

/** What Lock in calls the moment, by a general warm-up's set. `open` has no moment: it asks differently. */
const EVENT_BY_SET: Record<QuestionSet, string> = {
  interview: "interview",
  speech: "speech",
  talk: "talk",
  update: "update",
  conversation: "conversation",
  exam: "exam",
  ahead: "big moment",
  open: "day",
};

const GREETING =
  "Greet the user now in one short, warm sentence, introduce yourself as their warm-up partner, and ask what they're getting ready for.";
/** Their material already says what's ahead: asking them to repeat it is a chore, not a warm-up. */
const GREETING_KNOWN =
  "Greet the user now in one short, warm sentence, introduce yourself as their warm-up partner, and ask one easy question about what's ahead, using the background you have. Don't read it back to them.";

const ROUND_TEXT: Record<CoreRound, (mode: Mode) => string> = {
  loosen: () =>
    "Round: Loosen up. Keep it a friendly get-to-know-you conversation. Ask about them and what's ahead, follow up on what they say, and now and then share a small, light detail of your own so it feels two-way. One question at a time, short turns.",
  speed: () =>
    "Round: Speed. In one short sentence, say you're picking up the pace. Then ask quick, light questions that each take a few seconds to answer and switch topic every time: favorites, quick opinions, simple everyday facts, would-you-rather. One short sentence per question. After each answer react with at most two words, then ask the next one. Never mention how quick they were.",
  game: (mode) => `${GAME[mode]} ${NOTICE}`,
  lockin: (mode) => lockIn(mode, [], { sec: 45, only: false }),
};

/** Plain Game speed instructions. Sessions drive Game speed with the engine and gameStart() below. */
const GAME: Record<Mode, string> = {
  interview:
    "Round: Game speed. In one short sentence, say it's time for game speed. Ask the kind of questions they're likely to get in the interview they told you about, one at a time, each in one sentence. Now and then follow up with a short 'why?' or 'can you give me a number?'. After each answer give a brief, friendly acknowledgment and ask the next question.",
  exam:
    "Round: Game speed. In one short sentence, say it's time for game speed. Ask them to explain one idea from the subject they mentioned in about twenty seconds, then switch to a different topic for the next one. One short sentence per prompt. After each answer give a brief, friendly acknowledgment and move on.",
  presentation:
    "Round: Game speed. In one short sentence, say it's time for game speed. Ask them to deliver the opening of their talk as if the audience were in front of them, and listen without interrupting while they do. Then ask the kind of audience question they might get, one at a time, each in one sentence.",
  quick:
    "Round: Game speed. In one short sentence, say it's time for game speed. Ask quick, practical questions about the moment they're preparing for, one at a time, each in one sentence. After each answer give a brief, friendly acknowledgment and ask the next.",
};

const ALWAYS =
  "Do not say round names, numbers or times. Go straight into your sentence: do not open with a short sound like 'mm' and then pause. Never grade, rate or count their answers.";

export function roundInstruction(
  mode: Mode,
  round: RoundId,
  opts: { first: boolean; resumed?: boolean; keyPoints?: string[]; lockInSec?: number; lockInOnly?: boolean; knowsWhatsAhead?: boolean; set?: QuestionSet | null },
): string {
  if (opts.resumed) return `The user paused and is back. Pick up where you left off in this round with one short, easy sentence. ${ALWAYS}`;
  // The number checks and the rest are run by code; the voice has no part in them.
  if (round === "check1" || round === "check2" || round === "rest") return "";
  // A Lock in on its own has no time for introductions: the point is invited at once.
  const only = round === "lockin" && !!opts.lockInOnly;
  const intro = opts.first && !only ? `${opts.knowsWhatsAhead ? GREETING_KNOWN : GREETING} After they answer, follow this round. ` : "";
  const body = round === "lockin" ? lockIn(mode, opts.keyPoints ?? [], { sec: opts.lockInSec ?? 45, only, set: opts.set }) : ROUND_TEXT[round](mode);
  return `${intro}${body} ${ALWAYS}`;
}

const POINTS = ["", "one point", "two points", "three points"];
/** A Lock in this long has room to say the points a second time; a shorter one ends after the first. */
const SECOND_PASS_SEC = 90;

/**
 * Lock in asks for as many points as they confirmed (none typed: one idea), reflects back only
 * what they said in one short sentence, and ends on "You're ready." (the app closes a beat
 * later). No second pass in a short Lock in; in a long one only if there's clearly time.
 */
function lockIn(mode: Mode, typed: string[], o: { sec: number; only: boolean; set?: QuestionSet | null }): string {
  const points = typed.slice(0, 3);
  const event = o.set ? EVENT_BY_SET[o.set] : EVENT[mode];
  const n = points.length;
  const them = n > 1 ? "them" : "it";
  const again = o.sec >= SECOND_PASS_SEC ? ` Only if there's clearly time left after that, invite them to say ${n > 1 ? "each one" : "it"} once more, shorter, the way they'd say it for real.` : "";
  // The app listens for "You're ready." at the end of a turn (lib/session/wind-down.ts endsReady) and closes a beat later.
  // In a real session the reflection on three points ran fourteen seconds: a stated limit keeps it to a breath.
  const brief = n > 1 ? " Name each point in a couple of their own words; don't retell them." : "";
  const finish = `When they finish, reflect back only what they actually said, in one short sentence of at most fifteen words, using a few of their own words; don't add to it or fill in anything they left out.${brief}${again} Then end with the words "You're ready." and stop there: the app takes it from there a moment later. Never say "ready" before that, not even "when you're ready". Keep it calm; don't fill quiet moments with chatter.`;
  if (n === 0) {
    const ask = o.only
      ? `Start right away, with no greeting or introduction. Say, in these words or very close: "Say the one thing you want them to remember, just as you'll say it in the room."`
      : o.set === "open"
        ? // Nothing is known to be ahead: the one thing is theirs to choose, and any day has one.
          `Round: Lock in. In one short sentence, say it's time to lock in. Ask them to say, out loud, the one thing they'd most like to say well today, just as they'd say it.`
        : `Round: Lock in. In one short sentence, say it's time to lock in. Ask them to say, out loud, the one thing they most want to land in their ${event}, just as they'll say it.`;
    return `${ask} Listen without interrupting. ${finish}`;
  }
  const list = points.map((p, i) => `${i + 1}) ${p}`).join(" ");
  const ask = o.only
    ? `Start right away, with no greeting or introduction. Say, in these words or very close: "Say your ${n === 1 ? "point" : POINTS[n]}, just as you'll say ${them} in the room."`
    : `Round: Lock in. In one short sentence, say it's time to lock in. Ask them to say, out loud, the ${POINTS[n]} they wrote down to land in their ${o.set === "open" ? "big moment" : event}${n > 1 ? ", one at a time" : ""}.`;
  return `${ask} They wrote ${n === 1 ? "it" : "these"} down beforehand: ${list}. Don't read ${them} out first: let them say ${them}. If they get stuck, give a small hint from the list. Don't wait for more than ${n === 1 ? "this one" : `these ${n}`}. Listen without interrupting. ${finish}`;
}

/**
 * Silent context (thinking.append) shortly before a spoken round ends, so the
 * voice wraps up instead of being cut off when the next round starts. No times
 * in it: the voice never says one.
 */
export function roundEnding(next: RoundId): string {
  const hold = "This part is about to end. Don't ask anything new or start a new topic. Let them finish what they're saying.";
  if (next === "speed")
    return `${hold} Then, in one short, warm sentence, hand over to the quick drills, for example: "Nice. Let's pick up the pace with some quick drills." Then stay quiet: a recorded voice runs the drills.`;
  if (next === "check1" || next === "check2" || next === "rest")
    return `${hold} Then, in one short, warm sentence, say the app has a short number check for them now. Then stay quiet: a recorded voice runs it.`;
  return `${hold} Then acknowledge it briefly and warmly. The next part starts in a moment.`;
}

/* ---------- Game speed, driven by code ---------- */

const GAME_STYLE: Record<Mode, string> = {
  interview: "These are likely interview questions. Ask each in one natural sentence, like a friendly interviewer.",
  exam: "These are quick 'explain it' prompts on their subject. Ask each in one short sentence and keep it moving.",
  presentation: "When they deliver their opening, let them finish it without interrupting. After that, ask each question the way a curious audience member would.",
  quick: "These are practical questions about what's ahead. Ask each in one natural sentence.",
};

const quote = (t: string) => `"${t.replace(/"/g, "'")}"`;

/**
 * Game speed should leave them confident: the voice
 * names what worked, specifically and only when it's true. Never a verdict on
 * the whole answer, never a correction, never a number.
 */
const NOTICE =
  "After each answer, if one thing in it genuinely worked (a concrete detail, a clear example, a strong line), name it in a few warm, specific words, for example: 'the rota example made that concrete.' Do this now and then, not after every answer, and only when it's true; otherwise just acknowledge briefly and kindly. Only ever point out what worked: never judge the whole answer, never correct, rate or score it, and never mention a number or how quickly they answered.";

/** How a general warm-up's questions are asked, by what is known. */
const SET_STYLE = (set: QuestionSet) =>
  set === "open"
    ? "These are easy, open questions that get them thinking as they talk. Ask each in one natural sentence."
    : "These are practical questions about what's ahead. Ask each in one natural sentence.";

/** What the voice is told is ahead, in the app's own fixed words (never theirs), so nobody is asked twice. */
function known(set: QuestionSet | null | undefined): string {
  if (!set) return "";
  if (set === "open") return " Nothing is known about what's ahead for them, and nothing needs to be: don't ask.";
  if (set === "ahead") return " Something is coming up for them: don't ask them again what it is.";
  return ` What's ahead for them: ${SET_LABEL[set]}. Don't ask them again what it is.`;
}

/** The opener's hold: a first line gets an answer when they stop; a whole opening is waited for, pauses and all. */
export type Hold = "line" | "full";
export const holdFor = (mode: Mode, style?: Hold): Hold => style ?? (mode === "quick" ? "line" : "full");

/**
 * Game speed's round start (instructions.append, the voice speaks now). The
 * app hands over every next question; the voice asks them in its own words.
 * It comes back from the drills with a few warm words and the question: no
 * round is announced and nothing about what comes next is explained.
 */
export function gameStart(mode: Mode, first: Prompt, opts: { resumed: boolean; carryOn?: boolean; hold?: Hold; set?: QuestionSet | null }): string {
  // Paused in the middle of their opening: they pick it up again, nothing new is asked.
  const lead = opts.carryOn
    ? "The user is back, in the middle of their opening. If they've already picked it up again, say nothing. Otherwise, in one short, easy sentence, welcome them back and invite them to carry on from where they left off."
    : opts.resumed
      ? `The user is back. In one short, easy sentence, welcome them back, then ask: ${quote(first.text)}`
      : `Round: Game speed. The quick drills have just ended and you're talking with them again.${known(opts.set)} Pick the conversation back up in a few warm words, then ask: ${quote(first.text)} Don't announce a new part or explain what's coming: just ask. You didn't hear the drills, so don't say how they went.`;
  // In a real test, a two-second pause into the opening let the voice take the turn.
  // A prompt for a first line is held for that line (and for more, if they go on), not for a long speech;
  // a prompt for a whole opening is held through its pauses.
  const hold =
    first.kind !== "opener"
      ? ""
      : holdFor(mode, opts.hold) === "line"
        ? " This is their opening line: let them say all of it, and if they carry on past the first sentence, let them, without interrupting and with no 'mm-hm' or other sounds. Speak once they clearly stop."
        : " This is their opening: let them give all of it. Stay completely silent while they speak and through their pauses, even long ones, with no 'mm-hm' or other sounds. Only speak once they clearly finish or say they're done. Never cut into their opening.";
  const style = opts.set ? SET_STYLE(opts.set) : GAME_STYLE[mode];
  return `${lead}${hold} From now on the app gives you each next question as context. Ask them one at a time, in your own natural words, keeping their meaning. ${NOTICE} Then ask the next one. ${style} ${ALWAYS}`;
}

/** A follow-up made from their own words; the planned one is only for when nothing stands out. */
const pickUpOn = (p: Prompt) => `ask one short follow-up about something specific they just said, in your own words. If nothing stands out, ask: ${quote(p.text)}`;

/**
 * Silent context (thinking.append) while they answer: what to ask next. `afterOpening`: they're giving
 * their opening, so the question waits until all of it is done, not the first pause.
 */
export function gameNext(p: Prompt, replace = false, opts: { afterOpening?: boolean; mode?: Mode; hold?: Hold } = {}): string {
  if (replace) return `Change of plan: drop the question you were given to ask next. Instead, once they finish this answer, acknowledge it in a few words, then ask: ${quote(p.text)}`;
  // One more go at the first thing they said, only if the follow-up brought out something worth putting in it.
  if (p.kind === "second_take")
    return `Next, once they finish this answer: if it gave you a clear, concrete detail, invite one short second take: ask them to say ${p.takeOf ?? "it"} once more, with that detail in it. Offer it once, warmly, as a chance to enjoy saying it again, never as a correction, and don't ask for a third. If no clear detail came up, skip the second take and ask: ${quote(p.text)}`;
  const ask = p.free ? pickUpOn(p) : `ask: ${quote(p.text)}`;
  if (opts.afterOpening && (opts.hold ?? (opts.mode === "quick" ? "line" : "full")) === "line")
    return `Next, once they've said their opening line and clearly stopped (if they carry on, let them): thank them for it in a few words and ${ask}`;
  if (opts.afterOpening)
    return `Next, once they have finished their whole opening: wait until they say they're done or clearly stop for good. A pause of a few seconds, even after a full sentence, is not the end; stay silent through it. Then thank them warmly for the opening in a few words and ${ask}`;
  if (p.free) return `Next, once they finish this answer: ${pickUpOn(p)}`;
  if (p.kind === "follow_up") return `Next, once they finish this answer: ask this short follow-up about what they just said: ${quote(p.text)}`;
  return `Next, once they finish this answer: acknowledge it in a few words (if one thing in it genuinely worked, name that), then ask: ${quote(p.text)}`;
}

/** After 5 seconds of silence (instructions.append, speak now). Never scolds. */
export function gameNudge(p: Prompt | null): string {
  const easier = p ? ` Then offer an easier one instead: ${quote(p.text)}` : " Then rephrase your question more simply.";
  return `They've gone quiet. In one short, kind sentence, say there's no rush and that it's fine to skip that one or come at it from a different angle.${easier} ${ALWAYS}`;
}

/**
 * They spoke last and nobody has said anything for a few seconds
 * (instructions.append, the voice speaks now). The voice may have had nothing
 * new to ask, or may be waiting for more: either way it picks the
 * conversation up, without pointing at the silence.
 */
export function gamePickUp(p: Prompt): string {
  return `They've finished speaking and are waiting for you. Say a few warm words about what they just said, then ask this, instead of any question you were still holding: ${quote(p.text)} Don't mention the pause. ${ALWAYS}`;
}

/**
 * The answer ran past its window. Without `cutIn`: silent context, move on at
 * the next pause. With it: speak now, over the end of their sentence if need
 * be (otherwise the voice starts, stops for them, then starts again).
 * Openings are never cut into: one far past its window
 * only gets a move-on once they clearly finish a sentence. Warm, never a verdict.
 */
export function gameMoveOn(cutIn: boolean, opts: { opener?: boolean; mode?: Mode } = {}): string {
  if (opts.opener) {
    const ask = opts.mode === "presentation" ? "ask the next question as an audience question" : "ask the next question";
    return `Their opening is running long. Don't interrupt it. When they clearly finish a sentence and pause, thank them warmly for the opening in a few words, then ${ask}. ${ALWAYS}`;
  }
  if (!cutIn)
    return `They've been answering for a while. At their next natural pause, thank them warmly in a few words and ask the next question. Do not interrupt them mid-sentence. ${ALWAYS}`;
  return `Cut in now, even though they're still talking, the way a friendly partner keeps things moving: a few warm words (for example 'Love that, let me jump in'), then ask the next question. Start right away. If they keep talking for a moment as you start, don't stop and wait this time: carry on calmly and finish your short sentence and the question. This overrides waiting for them to finish. Keep it kind: you're moving the game along, not judging the answer. ${ALWAYS}`;
}

/** The early-end offer (conductor rule 6). The user decides with the Wrap up button. */
export const GAME_OFFER_END = `When they finish this answer, tell them in one short, warm sentence that they sound sharp and ready, and that they can tap Wrap up to finish now, or keep going. Then ask the next question as usual. If they say they'd like to stop, tell them to tap Wrap up. ${ALWAYS}`;

/** Background for the voice at connect: what Game speed is about (from their material). */
/**
 * How readily the voice replies in a pause, by the first round a connection serves (GPT-Live's
 * `speech_eagerness`, fixed for the connection's life). "low" everywhere: measured with the real
 * voice, the default ("medium") took the turn while they were only pausing several times a session,
 * mostly in Loosen up, and "low" hardly ever did, with replies no more than a few tenths of a second
 * later. The voice speaking into an opening after a short pause happened either way: the opening's
 * protection covers that. Speed is run by code; its value is never used.
 */
export const ROUND_EAGERNESS: Record<CoreRound, Eagerness> = { loosen: "low", speed: "low", game: "low", lockin: "low" };

export function eagernessFor(round: RoundId | null): Eagerness {
  return round && round in ROUND_EAGERNESS ? ROUND_EAGERNESS[round as CoreRound] : "low";
}

export function voiceBackground(context: string, reconnect: boolean): string {
  const again = reconnect
    ? "You have already been warming up with this person for a few minutes: a friendly chat, then quick drills run by the app. Carry on as the same partner: don't greet them again or ask again what they're getting ready for. Stay silent until the next round's instructions arrive. "
    : "";
  const bg = context.trim() ? `Background on what they're preparing for: ${context.trim()}` : "";
  return `${again}${bg}`.trim();
}

/** Fixed closing lines. Said verbatim by the voice; shown on screen too. No numbers, ever. */
export const CLOSING_LINES: Record<Mode, string> = {
  interview: "That's time. You're warmed up and ready. Go get that interview.",
  exam: "That's time. Your mind is warmed up. Go show what you know.",
  presentation: "That's time. You're warmed up and ready. Go give a great talk.",
  quick: "That's time. You're warmed up and ready. Go get it.",
};
