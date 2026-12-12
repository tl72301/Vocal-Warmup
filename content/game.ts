import type { Mode } from "@/lib/conductor/plan";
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
 * General questions, for any moment. Loosen up has already asked what it is, so none asks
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
  return {
    source: "builtin",
    context: "",
    opener: OPENERS[mode],
    questions: BANKS[mode],
    keyPoints: [],
  };
}
