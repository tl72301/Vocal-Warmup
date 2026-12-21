import type { Mode } from "@/lib/conductor/plan";
import type { QuestionSet } from "@/lib/plan/cue";
import type { BankQuestion, Difficulty, QuestionBank } from "@/lib/plan/types";

/**
 * Built-in Game speed banks for when there is no material (or the planner is
 * slow). Friendly, general, and graded from warm-up to stretch.
 */

const q = (difficulty: Difficulty, text: string, ...followUps: string[]): BankQuestion => ({ difficulty, text, followUps });

const INTERVIEW: BankQuestion[] = [
  q("warmup", "What's something you've worked on recently that you enjoyed?", "What made it fun?"),
  q("warmup", "What drew you to this kind of role?", "When did you first notice that?"),
  q("warmup", "How would a friend describe how you work?", "Would your manager agree?"),
  q("easy", "What's a strength you'd want an interviewer to remember?", "Can you give a quick example?"),
  q("easy", "Tell me about a project you're proud of.", "What was your part in it?"),
  q("easy", "What kind of team brings out your best work?", "Why that kind?"),
  q("medium", "Tell me about a time you had to learn something fast.", "How did you get up to speed?"),
  q("medium", "Describe a disagreement with a colleague and how it ended.", "What would you do the same next time?"),
  q("medium", "How do you decide what to work on first when everything is urgent?", "Can you give a real example?"),
  q("hard", "Tell me about a decision you made with incomplete information.", "How did it turn out?"),
  q("hard", "What's a piece of feedback that changed how you work?", "What did you do differently afterwards?"),
  q("hard", "Tell me about a time something you owned didn't go to plan.", "What did you learn?"),
  q("stretch", "What result are you proudest of, and can you put a number on it?", "How did you measure it?"),
  q("stretch", "Why should we pick you over someone with more experience?", "What would they miss that you'd bring?"),
  q("stretch", "What would you get done in your first ninety days here?", "What would you measure?"),
];

const EXAM: BankQuestion[] = [
  q("warmup", "Explain what photosynthesis does, in about twenty seconds.", "Where does it happen?"),
  q("warmup", "Explain why we have seasons.", "What would change if Earth didn't tilt?"),
  q("warmup", "Explain what a budget is, as if to a friend.", "Why does it help?"),
  q("easy", "Explain how a vaccine helps the body.", "What's an example?"),
  q("easy", "Explain the difference between weather and climate.", "Give me one example of each."),
  q("easy", "Explain what supply and demand means.", "What happens when supply drops?"),
  q("medium", "Explain how interest on a loan works.", "Why does the rate matter so much?"),
  q("medium", "Explain why the sky looks blue.", "So why are sunsets red?"),
  q("medium", "Explain what makes an argument persuasive.", "What's a common mistake?"),
  q("hard", "Explain the difference between correlation and causation.", "What's an example people get wrong?"),
  q("hard", "Explain how an election result can differ from the popular vote.", "Why might a system be designed that way?"),
  q("hard", "Explain why ice floats.", "Why does that matter for lakes?"),
  q("stretch", "Explain inflation and one way to slow it.", "What's the tradeoff?"),
  q("stretch", "Explain how you'd check whether a news claim is true.", "What would make you doubt it?"),
  q("stretch", "Explain why a small change can have a big effect, with an example.", "Where else do you see that?"),
];

const PRESENTATION: BankQuestion[] = [
  q("warmup", "What got you interested in this topic?", "When did that start?"),
  q("warmup", "Who is this talk really for?", "What do they care about most?"),
  q("warmup", "What's the one thing you want us to remember?", "Why that one?"),
  q("easy", "Can you give us a quick example of what you mean?", "How common is that?"),
  q("easy", "What would you like us to do after this talk?", "What's the first step?"),
  q("easy", "What surprised you most while preparing this?", "Why was it surprising?"),
  q("medium", "How is this different from what's been tried before?", "Why will it work this time?"),
  q("medium", "What would it take to get started?", "How long would that take?"),
  q("medium", "Who might disagree with you, and why?", "What would you say to them?"),
  q("hard", "What's the biggest risk in what you're proposing?", "How would you handle it?"),
  q("hard", "How do you know this works?", "What's your strongest evidence?"),
  q("hard", "What would you cut if you had half the budget?", "Why that?"),
  q("stretch", "What's the number that best shows this matters?", "Where does it come from?"),
  q("stretch", "If this fails, what's the most likely reason?", "What would you watch for?"),
  q("stretch", "Why now, and not a year from now?", "What changes if we wait?"),
];

/**
 * Something is ahead, and the app can't tell what kind. Loosen up has already asked what it is, so none asks
 * for the situation again. Same-level questions are asked in this order: after their
 * first sentence (the opener), a question they're likely to hear, then one easy takeaway.
 * No question asks for a number: not every moment deals in them.
 */
const QUICK: BankQuestion[] = [
  q("easy", "What's the question you're most likely to hear? Answer it the way you would there.", "And if they push a little further?"),
  q("easy", "If they remember one thing from you, what should it be?", "Say it in one line."),
  q("easy", "What's one thing you know really well about this?", "How would you explain it simply?"),
  q("warmup", "Who will you be talking to?", "What do they care about?"),
  q("warmup", "Where will you be when it starts?", "Who'll be there with you?"),
  q("warmup", "How do you want to come across?", "What will help you sound like that?"),
  q("medium", "What question are you hoping they won't ask?", "How would you answer it anyway?"),
  q("medium", "What's a story that shows what you mean?", "What's the point of it in one line?"),
  q("medium", "Why does this matter to you?", "What would you tell a friend about it?"),
  q("hard", "What's the hardest part of it for you?", "What would make it easier?"),
  q("hard", "If you had to sum it up in one sentence, what would you say?", "Now in five words?"),
  q("hard", "If someone pushed back, what would they say?", "And how would you answer them?"),
  q("stretch", "What would make today a great outcome?", "How will you know?"),
  q("stretch", "What's the strongest point you can make for your side?", "What makes it convincing?"),
  q("stretch", "How would you explain it to someone who disagrees?", "What's the one thing you'd want them to accept?"),
];

const OPENERS: Record<Mode, string> = {
  interview: "Let's start like the real thing: tell me about yourself.",
  exam: "Let's start with something central to your subject: explain the main idea you expect to come up.",
  presentation: "Let's hear your opening, as if the audience were in front of you.",
  // Works without memory of the chat before it: the live voice can be a fresh one after the drills.
  quick: "Let's hear the first sentence you'll actually use when this starts, just as you'll say it.",
};

const BANKS: Record<Mode, BankQuestion[]> = { interview: INTERVIEW, exam: EXAM, presentation: PRESENTATION, quick: QUICK };

export function builtinBank(mode: Mode): QuestionBank {
  // The general mode's built-in questions depend on what is known: with nothing known yet, something is assumed ahead.
  if (mode === "quick") return generalBank("ahead");
  return {
    source: "builtin",
    context: "",
    opener: OPENERS[mode],
    questions: BANKS[mode],
    keyPoints: [],
  };
}

/* ---------- A general warm-up's sets: the later questions fit what is known, and work when nothing is ---------- */

/** A speech or a toast: a wedding, a farewell, a thank-you. Nothing here assumes which. */
const SPEECH: BankQuestion[] = [
  q("easy", "What's the one story you'll definitely tell?", "What's the best moment in it?"),
  q("easy", "How do you want people to feel when you finish?", "Which line gets them there?"),
  q("easy", "What's the one thing you most want to say to them?", "Say it in one line."),
  q("warmup", "Who's it for?", "What are they like?"),
  q("warmup", "Who'll be in the room?", "Who do you most want to reach?"),
  q("warmup", "What mood are you going for?", "What will help you set it?"),
  q("medium", "How does it end? Say your last line.", "What do you want to happen right after?"),
  q("medium", "What's a line you're looking forward to saying?", "Why that one?"),
  q("medium", "Where will you pause and let something land?", "What comes right after it?"),
  q("hard", "If you had half the time, what would you keep?", "And what goes first?"),
  q("hard", "Which part are you least sure of?", "How could you make it simpler?"),
  q("stretch", "Sum the whole thing up in one sentence.", "Now in five words?"),
  q("stretch", "If you lost your place, how would you pick it back up?", "Which line gets you back in?"),
];

/** An update to a team: a stand-up, a status report, a project review. */
const UPDATE: BankQuestion[] = [
  q("easy", "Where do things stand right now, in a sentence or two?", "What's changed since they last heard?"),
  q("easy", "What's the one thing they should remember?", "Say it in one line."),
  q("easy", "What happens next on it?", "Who's doing that?"),
  q("warmup", "Who's in the room for this?", "Who most needs to hear it?"),
  q("warmup", "What's gone well since last time?", "What made that work?"),
  q("warmup", "What's the next milestone?", "What has to happen before it?"),
  q("medium", "What's the biggest risk right now?", "What are you doing about it?"),
  q("medium", "What decision do you need today?", "What happens if it waits?"),
  q("medium", "What question are you expecting?", "How will you answer it?"),
  q("hard", "If someone asks why it's taking this long, what do you say?", "And what would speed it up?"),
  q("hard", "What would you cut if you had to?", "Why that?"),
  q("stretch", "If they push back on what you're asking for, what's your answer?", "What's the one thing you'd hold firm on?"),
  q("stretch", "How will you know it worked?", "When will you know?"),
];

/** A conversation that matters: asking for something, giving feedback, clearing the air. */
const CONVERSATION: BankQuestion[] = [
  q("easy", "What's the one thing you need them to hear?", "Say it in one line."),
  q("easy", "What do you want to come out of it?", "What would be a good first step?"),
  q("easy", "What's an example you can point to?", "How will you put it?"),
  q("warmup", "Who's it with?", "How do things usually go between you?"),
  q("warmup", "What do you appreciate about them?", "How could you say that to them?"),
  q("warmup", "What tone do you want it to have?", "What will help you set it?"),
  q("medium", "What do you think they'll say first?", "How will you answer?"),
  q("medium", "What matters to them here?", "How can you show you've heard that?"),
  q("medium", "What are you willing to give on?", "And what isn't on the table?"),
  q("hard", "What's the hardest thing you have to say? Say it the way you'd like to.", "Could it be one sentence shorter?"),
  q("hard", "If it gets tense, what will you say to slow things down?", "What helps you stay steady?"),
  q("stretch", "If they say no, what's your next line?", "What would you ask for instead?"),
  q("stretch", "How will you close the conversation?", "What do you want them to remember?"),
];

/** An exam on a subject the app knows nothing about: every prompt is about their subject, in their words. */
const ORAL: BankQuestion[] = [
  q("easy", "Explain one key idea as if to a friend.", "What's an example?"),
  q("easy", "What's a question you'd love to get?", "Give me the first two sentences of your answer."),
  q("easy", "Which two ideas are easy to mix up?", "How do you tell them apart?"),
  q("warmup", "Which part of the subject do you know best?", "What makes it click for you?"),
  q("warmup", "What's a term from it you could define right now?", "Use it in a sentence."),
  q("warmup", "What's the first thing you'd tell someone new to the subject?", "Why start there?"),
  q("medium", "Pick a topic you find harder and explain what you do know.", "Which piece would you look up?"),
  q("medium", "How do two of the main ideas connect?", "Where does that show up?"),
  q("medium", "What's a common mistake in this subject?", "How do you avoid it?"),
  q("hard", "What question are you hoping doesn't come up? Start answering it anyway.", "What's the first step?"),
  q("hard", "Apply one idea to a real example.", "What would change the answer?"),
  q("stretch", "If the examiner asks why that matters, what do you say?", "Who would see it differently?"),
  q("stretch", "Where does one of those ideas stop working?", "What takes over there?"),
];

/**
 * Nothing is known about what's ahead, and nothing needs to be: questions that are easy to
 * start on, get them thinking as they speak, and work for anyone on any day. Each of the
 * first three can open the round.
 */
const OPEN: BankQuestion[] = [
  q("easy", "Tell me about something you've enjoyed lately.", "What would make me want to try it?"),
  q("easy", "Tell me about a place you like going.", "What would I notice first?"),
  q("easy", "What's something you could happily explain to anyone?", "Give me the one-minute version."),
  q("warmup", "What's been the best part of your week so far?", "What made it good?"),
  q("warmup", "What's a small thing that reliably makes your day better?", "When did you find that out?"),
  q("warmup", "What's something you're looking forward to?", "What's the best part of it?"),
  q("medium", "What's one thing you'd like to say well today?", "Say it the way you'd like it to come out."),
  q("medium", "What's something you've changed your mind about?", "What changed it?"),
  q("medium", "Describe someone you admire, without saying their name.", "What have you picked up from them?"),
  q("hard", "What's an opinion you'd happily defend?", "What's the best argument against it?"),
  q("hard", "Explain something you know well to someone who's never heard of it.", "What do people usually get wrong about it?"),
  q("stretch", "Make the case for something you think is underrated.", "What would win over a sceptic?"),
  q("stretch", "If you had one minute with a room full of people, what would you tell them?", "Which line would they remember?"),
];

interface GeneralSet {
  /** Ways to ask for the first thing they'll say; one is used per visit. Empty: the round opens on a question. */
  firsts: string[];
  /** A first line, or a whole opening the voice holds for. */
  style: "line" | "full";
  /** The follow-up to it when nothing they said stands out. */
  followUp: string;
  /** What a second take would be of, as the voice is told. */
  takeOf: string;
  questions: BankQuestion[];
}

const GENERAL: Record<QuestionSet, GeneralSet> = {
  interview: {
    firsts: ["Tell me a little about yourself.", "Let's start the way these usually do: tell me a little about yourself.", "Walk me through who you are, in a minute or less."],
    style: "full",
    followUp: "What's one example that shows that?",
    takeOf: "the first sentence or two of their introduction",
    questions: INTERVIEW,
  },
  speech: {
    firsts: ["Say your first line as if everyone just turned to listen.", "The room's gone quiet and they're all looking at you: say your first line.", "Everyone's just turned to you. What's your first line?"],
    style: "line",
    followUp: "What little detail in it makes you smile?",
    takeOf: "their first line",
    questions: SPEECH,
  },
  talk: {
    firsts: ["Let's hear your opening line, as if the room just went quiet.", "You're on: say the first thing the room will hear.", "The room's just gone quiet. Give me your opening line."],
    style: "line",
    followUp: "What do you want them thinking right after that?",
    takeOf: "their opening line",
    questions: PRESENTATION,
  },
  update: {
    firsts: ["Give me the headline you want the team to hear.", "Start with the headline: what should the team hear first?", "One line first: what's the headline of your update?"],
    style: "line",
    followUp: "What do you need from them?",
    takeOf: "their headline",
    questions: UPDATE,
  },
  conversation: {
    firsts: ["How would you open the conversation?", "Say the first thing you'll say when you sit down together.", "How do you want to start it? Say your first line."],
    style: "line",
    followUp: "What would you like to happen next?",
    takeOf: "their opening words",
    questions: CONVERSATION,
  },
  exam: {
    firsts: ["Explain the idea you most expect to come up, in a few sentences.", "Start with the big one: explain the idea you most expect to be asked about.", "Pick the topic you know best and explain it in a few sentences."],
    style: "full",
    followUp: "What's an example of that?",
    takeOf: "that explanation, in one or two sentences",
    questions: ORAL,
  },
  ahead: {
    // Each works without memory of the chat before it: the live voice can be a fresh one after the drills.
    firsts: [
      "Let's hear the first sentence you'll actually use when this starts, just as you'll say it.",
      "Say the first thing you'll actually say when it starts, just as you'll say it.",
      "Picture the moment it starts: what's the first sentence you'll actually use?",
    ],
    style: "line",
    followUp: "What do you want them to think right after that?",
    takeOf: "their first sentence",
    questions: QUICK,
  },
  open: { firsts: [], style: "line", followUp: "", takeOf: "what they told you about first, in a sentence or two", questions: OPEN },
};

/** The same questions, with each level's group turned by `visit`: a different one comes first each time. */
function turned(questions: BankQuestion[], visit: number): BankQuestion[] {
  const out: BankQuestion[] = [];
  const seen = new Set<Difficulty>();
  // Groups keep the order they have in the set (the easy ones first: the round starts there).
  for (const x of questions) {
    if (seen.has(x.difficulty)) continue;
    seen.add(x.difficulty);
    const group = questions.filter((y) => y.difficulty === x.difficulty);
    const by = ((visit % group.length) + group.length) % group.length;
    out.push(...group.slice(by), ...group.slice(0, by));
  }
  return out;
}

/**
 * A general warm-up's built-in bank for what is known (lib/plan/cue.ts). `visit` (how many
 * warm-ups this device has kept) varies the first prompt and the order within a level, so
 * the same person doesn't start on the same words every time.
 */
export function generalBank(set: QuestionSet, visit = 0): QuestionBank {
  const g = GENERAL[set];
  const v = Math.max(0, Math.floor(visit));
  return {
    source: "builtin",
    context: "",
    opener: g.firsts.length ? g.firsts[v % g.firsts.length] : "",
    questions: turned(g.questions, v),
    keyPoints: [],
    set,
    openerStyle: g.style,
    ...(g.followUp ? { openerFollowUp: g.followUp } : {}),
    takeOf: g.takeOf,
    freeFollowUps: true,
  };
}
