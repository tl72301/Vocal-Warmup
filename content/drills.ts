/**
 * The Speed round's content: sprint categories, quick switch questions and the
 * few fixed lines that run the round. Everything here is pre-rendered to audio
 * (scripts/render-prompts.mjs) in the session voice, so the app plays exact
 * clips and knows exactly when each prompt ends.
 *
 * Tone: friendly and light. Quick answers, no trick questions, nothing that
 * makes anyone feel tested.
 */

export interface Prompt {
  id: string;
  text: string;
}

/** Category sprints: name as many as you can in 30 seconds. */
export const CATEGORIES: { id: string; name: string; say: string }[] = [
  { id: "cat-animals", name: "animals", say: "Animals." },
  { id: "cat-fruits", name: "fruits", say: "Fruits." },
  { id: "cat-kitchen", name: "things in a kitchen", say: "Things in a kitchen." },
  { id: "cat-sports", name: "sports", say: "Sports." },
  { id: "cat-countries", name: "countries", say: "Countries." },
  { id: "cat-jobs", name: "jobs", say: "Jobs." },
  { id: "cat-instruments", name: "musical instruments", say: "Musical instruments." },
  { id: "cat-blue", name: "things that are blue", say: "Things that are blue." },
  { id: "cat-breakfast", name: "breakfast foods", say: "Breakfast foods." },
  { id: "cat-cities", name: "cities", say: "Cities." },
  { id: "cat-camping", name: "things you'd take camping", say: "Things you'd take camping." },
  { id: "cat-games", name: "board games and card games", say: "Board games and card games." },
  { id: "cat-vegetables", name: "vegetables", say: "Vegetables." },
  { id: "cat-beach", name: "things at a beach", say: "Things at a beach." },
  { id: "cat-clothing", name: "clothing", say: "Clothing." },
  { id: "cat-office", name: "things in an office", say: "Things in an office." },
  { id: "cat-desserts", name: "desserts", say: "Desserts." },
  { id: "cat-birds", name: "birds", say: "Birds." },
  { id: "cat-drinks", name: "drinks", say: "Drinks." },
  { id: "cat-tools", name: "tools", say: "Tools." },
  { id: "cat-weather", name: "kinds of weather", say: "Kinds of weather." },
  { id: "cat-hobbies", name: "hobbies", say: "Hobbies." },
  { id: "cat-school", name: "school subjects", say: "School subjects." },
  { id: "cat-travel", name: "ways to travel", say: "Ways to travel." },
];

/** Switch sprint: one quick question after another, topics jumping each time. */
export const SWITCH_QUESTIONS: Prompt[] = [
  "Cats or dogs?",
  "Name a red fruit.",
  "Coffee or tea?",
  "What did you have for breakfast?",
  "Favorite season?",
  "Say a word that rhymes with light.",
  "What's the capital of France?",
  "Name something you'd find in a garage.",
  "Beach or mountains?",
  "What's seven plus five?",
  "Name a color of the rainbow.",
  "One word for how you feel right now.",
  "What's your favorite snack?",
  "Name a planet.",
  "Sunrise or sunset?",
  "What's the last song you listened to?",
  "Name an animal that lives in the ocean.",
  "What's twelve minus four?",
  "Pick a superpower.",
  "Name something that's round.",
  "Morning person or night owl?",
  "What's your go-to pizza topping?",
  "Name a city you'd love to visit.",
  "Spell the word cat backwards.",
  "What's something that makes you laugh?",
  "Name a kind of tree.",
  "Book or movie?",
  "What's three times four?",
  "Name a vegetable that's green.",
  "Hot or cold weather?",
  "What's your favorite day of the week?",
  "Name a musical instrument.",
  "Pancakes or waffles?",
  "What's a word that starts with Z?",
  "Name something you'd pack for a trip.",
  "Text or call?",
  "What's the opposite of fast?",
  "Name a sport played with a ball.",
  "Sweet or salty?",
  "Name something in your pocket or bag right now.",
  "What's the first month of the year?",
  "Stairs or elevator?",
  "Name a fruit that's yellow.",
  "What's a good name for a goldfish?",
  "City or countryside?",
  "Name something that flies.",
  "What's ten plus ten?",
  "Window seat or aisle?",
].map((text, i) => ({ id: `q-${String(i + 1).padStart(2, "0")}`, text }));

/** Fixed lines that run the round. */
export const LINES = {
  sprintIntro: { id: "line-sprint-intro", text: "Speed round. I'll give you a category. Name as many as you can in thirty seconds." },
  sprintAgain: { id: "line-sprint-again", text: "Another one. Thirty seconds." },
  ready: { id: "line-ready", text: "Ready? Your category is" },
  go: { id: "line-go", text: "Go!" },
  sprintDone: { id: "line-sprint-done", text: "And time. Nice work." },
  switchIntro: { id: "line-switch-intro", text: "Now quick questions. Short answers, first thing that comes to mind." },
  moveOn: { id: "line-move-on", text: "No worries, next one." },
  // The closing lines (content/rounds.ts CLOSING_LINES), for when no live voice is connected
  // (an extra speed round, or the voice dropped): same words, played by code.
  closingInterview: { id: "line-closing-interview", text: "That's time. You're warmed up and ready. Go get that interview." },
  closingExam: { id: "line-closing-exam", text: "That's time. Your mind is warmed up. Go show what you know." },
  closingPresentation: { id: "line-closing-presentation", text: "That's time. You're warmed up and ready. Go give a great talk." },
  closingQuick: { id: "line-closing-quick", text: "That's time. You're warmed up and ready. Go get it." },
} satisfies Record<string, Prompt>;

/** Proof mode: the spoken lines around the number check, and the ten digits. Fixed recordings, like the drills. */
export const PROOF_LINES = {
  intro: { id: "line-proof-intro", text: "First, a quick number check. I'll say some numbers. When I say backwards, say them back in reverse order." },
  again: { id: "line-proof-again", text: "One more number check, same as before. Say them back in reverse order." },
  cue: { id: "line-proof-cue", text: "Backwards." },
  done: { id: "line-proof-done", text: "Thanks. That's the check." },
  rest: { id: "line-proof-rest", text: "Now rest quietly. I'll tell you when it's time for the second check." },
  restDone: { id: "line-proof-rest-done", text: "That's the rest session. Thanks." },
} satisfies Record<string, Prompt>;

export const DIGITS: Prompt[] = [
  { id: "digit-0", text: "Zero." },
  { id: "digit-1", text: "One." },
  { id: "digit-2", text: "Two." },
  { id: "digit-3", text: "Three." },
  { id: "digit-4", text: "Four." },
  { id: "digit-5", text: "Five." },
  { id: "digit-6", text: "Six." },
  { id: "digit-7", text: "Seven." },
  { id: "digit-8", text: "Eight." },
  { id: "digit-9", text: "Nine." },
];

export function allPrompts(): Prompt[] {
  return [...Object.values(LINES), ...Object.values(PROOF_LINES), ...DIGITS, ...CATEGORIES.map((c) => ({ id: c.id, text: c.say })), ...SWITCH_QUESTIONS];
}

/** A pure, seeded shuffle so a session's drills are reproducible from its seed. */
export function seededOrder<T>(items: T[], seed: number): T[] {
  let a = seed >>> 0 || 1;
  const rand = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
