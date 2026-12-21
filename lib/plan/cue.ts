/**
 * What the app can tell, on this device, about what the warm-up is for.
 *
 * A general warm-up starts with no setup. If a few words were typed, or the
 * person said what's ahead while chatting, the later questions can fit that
 * kind of moment. The reading is a keyword match that runs here: nothing is
 * sent anywhere to make it, and the only thing that ever leaves is one of the
 * fixed labels below (never the words that were typed or said).
 *
 * It is deliberately cautious: only words that name a kind of moment count,
 * a "not", a "no" or a past tense just before one cancels it, and two
 * different kinds in the same text count as none. No cue is a normal result:
 * the questions then work on their own.
 */

export const SITUATIONS = ["interview", "speech", "talk", "update", "conversation", "exam"] as const;
export type Situation = (typeof SITUATIONS)[number];
/**
 * The built-in question sets of a general warm-up: one per situation, `ahead`
 * (something is coming up, the app can't tell what kind) and `open` (nothing
 * is known, and nothing needs to be).
 */
export type QuestionSet = Situation | "ahead" | "open";
export const QUESTION_SETS: readonly QuestionSet[] = [...SITUATIONS, "ahead", "open"];

/** Where a cue came from: typed on Home, said aloud in the chat, a start time alone, or nowhere. */
export type CueSource = "typed" | "said" | "time" | "none";

/** What the partner is told about what's ahead. Fixed wording: never the person's own words. */
export const SET_LABEL: Record<QuestionSet, string> = {
  interview: "a job interview",
  speech: "a speech or a toast",
  talk: "a talk or a presentation",
  update: "an update to their team",
  conversation: "a conversation that matters to them",
  exam: "an exam",
  ahead: "",
  open: "",
};

/** How Home names the set a short note picks. */
export const SET_NAME: Record<QuestionSet, string> = {
  interview: "interview",
  speech: "speech and toast",
  talk: "talk and presentation",
  update: "team update",
  conversation: "conversation",
  exam: "exam",
  ahead: "general",
  open: "general",
};

const PATTERNS: Record<Situation, RegExp[]> = {
  interview: [/\binterviews?\b/, /\binterviewing(?! (a|an|the|some|two|three|my|our|new)? ?(candidates?|applicants?|someone|people|guests?))\b/, /\bscreening call\b/],
  speech: [
    /\btoast\b/,
    /\bbest man\b/,
    /\b(maid|matron) of honou?r\b/,
    /\bfather of the (bride|groom)\b/,
    /\bmother of the (bride|groom)\b/,
    /\beulogy\b/,
    /\bspeech\b(?! (therap|class|impediment|patholog|recognition))/,
    /\bcommencement\b/,
  ],
  talk: [
    /\bpresentation\b/,
    /\bpresenting\b/,
    /\bkeynote\b/,
    /\blecture\b/,
    /\bwebinar\b/,
    /\b(sales|investor|elevator|startup|product|funding)? ?pitch(ing)?\b(?! (black|dark|perfect))/,
    /\bdemo\b/,
    /\b(giving|give|my|a|the|tech|lightning|conference|ted|tedx) talk\b(?! (with|to)\b)/,
  ],
  update: [
    /\bstand-?up\b(?! (comedy|set|comic|routine|gig))/,
    /\b(project|status|team|weekly|sprint|progress|quarterly|monthly) (update|review|meeting|sync|report)\b/,
    /\b(giving|give|an|my) update\b/,
    /\ball[- ]hands\b/,
    /\bteam meeting\b/,
    /\bbriefing\b/,
    /\bstatus report\b/,
    /\bretro(spective)?\b/,
  ],
  conversation: [
    /\b(difficult|hard|tough|awkward|honest|serious|important|big) (conversation|talk|chat|discussion)\b/,
    /\b(a|the|have a|having a|that) (talk|conversation|chat|word) with\b/,
    /\bnegotiat(e|ing|ion)\b/,
    /\b(a|my) raise\b/,
    /\bpay rise\b/,
    /\bperformance review\b/,
    /\b(giving|give) (\w+ )?feedback\b/,
    /\bone[- ]on[- ]one\b/,
    /\b1[:-]1\b/,
    /\bapologi[sz]e\b/,
    /\bapology\b/,
    /\bresign(ing|ation)?\b/,
    /\bbad news\b/,
  ],
  exam: [
    /\b(oral |final |bar |board )?exams?\b/,
    /\borals\b/,
    /\bviva\b/,
    /\b(thesis|dissertation|phd|proposal) defen[cs]e\b/,
    /\bdefend(ing)? my (thesis|dissertation|phd)\b/,
    /\bmidterms?\b/,
    /\b(oral|speaking|language|driving) test\b/,
    /\bielts\b/,
    /\btoefl\b/,
    /\bquiz\b/,
  ],
};

/** Just before a match, these say it isn't ahead: it didn't happen, isn't happening, or already did. */
const CANCELS = /\b(no|not|never|nothing|without|isn't|isnt|don't|dont|doesn't|doesnt|didn't|didnt|haven't|havent|wasn't|wasnt|won't|wont|had|was|were|did|gave|last|yesterday|used to)\b/;
/** How many words before a match are checked for one of those. */
const CANCEL_WORDS = 4;

const normalise = (text: string) =>
  text
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[^a-z0-9':\- ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/**
 * The one kind of moment a text clearly names, or null. Two kinds, or none,
 * are both null: a guess would make the questions wrong, and the general ones
 * are never wrong.
 */
export function situationOf(text: string | undefined): Situation | null {
  const t = normalise(text ?? "");
  if (!t) return null;
  const found = new Set<Situation>();
  for (const s of SITUATIONS) {
    for (const re of PATTERNS[s]) {
      const g = new RegExp(re.source, "g");
      for (let m = g.exec(t); m; m = g.exec(t)) {
        const before = t.slice(0, m.index).trim().split(" ").slice(-CANCEL_WORDS).join(" ");
        if (!CANCELS.test(before)) found.add(s);
        if (m[0].length === 0) g.lastIndex++;
      }
    }
  }
  return found.size === 1 ? [...found][0] : null;
}

/** Of what they said in the chat, only the start counts: it answers "what are you getting ready for?". */
export const SAID_WORDS = 60;

export interface Cue {
  set: QuestionSet;
  from: CueSource;
}

/**
 * The question set for a general warm-up. A kind of moment they typed comes
 * first, then one they said; a note the app can't place, or a start time on
 * its own, still means something is ahead; otherwise nothing is assumed.
 * `said`: the person's own words from the chat, in order (they stay on the device).
 */
export function readCue(i: { typed?: string; said?: readonly string[]; hasEventTime?: boolean }): Cue {
  const typed = i.typed?.trim() ?? "";
  const fromTyped = situationOf(typed);
  if (fromTyped) return { set: fromTyped, from: "typed" };
  const start = (i.said ?? []).join(" ").split(/\s+/).filter(Boolean).slice(0, SAID_WORDS).join(" ");
  const fromSaid = situationOf(start);
  if (fromSaid) return { set: fromSaid, from: "said" };
  if (typed) return { set: "ahead", from: "typed" };
  if (i.hasEventTime) return { set: "ahead", from: "time" };
  return { set: "open", from: "none" };
}
