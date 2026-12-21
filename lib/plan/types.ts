/**
 * The question bank for Game speed and Lock in, built before the session from
 * the user's material (or from the built-in bank when there is none).
 *
 * Difficulty comes back from the model as a word, and code maps it to a level
 * 1–5 (rule 2: the model never produces a number).
 */

import type { QuestionSet } from "./cue";

export const DIFFICULTY = ["warmup", "easy", "medium", "hard", "stretch"] as const;
export type Difficulty = (typeof DIFFICULTY)[number];
export const levelOf = (d: Difficulty) => DIFFICULTY.indexOf(d) + 1;

export interface BankQuestion {
  difficulty: Difficulty;
  text: string;
  /** Short follow-ups the voice can use after an answer ("why?", "give me a number"). */
  followUps: string[];
}

export interface QuestionBank {
  /** Where this bank came from. */
  source: "material" | "builtin";
  /** One short paragraph the voice can use as background (role, subject or talk). */
  context: string;
  /** The opening prompt for Game speed: the opener (Interview), the opening (Presentation), or a first explain-it prompt (Exam). */
  opener: string;
  questions: BankQuestion[];
  /** Three key points suggested from the material (the user confirms or edits them). */
  keyPoints: string[];
  /** A general warm-up's built-in set (a fixed label, chosen on the device: lib/plan/cue.ts). */
  set?: QuestionSet;
  /**
   * What the opener asks for: a first line (a sentence or two: the voice answers when they stop)
   * or a whole opening (the voice holds through their pauses). Unset: by the mode.
   */
  openerStyle?: "line" | "full";
  /** The follow-up to the opener when nothing in it stands out (the voice is asked to pick up on their words first). */
  openerFollowUp?: string;
  /** What a second take would be of, as the voice is told ("their first line"). Unset: no second take is offered. */
  takeOf?: string;
  /** Follow-ups pick up on what they said, with the planned one as the fallback, and the first question gets one. */
  freeFollowUps?: boolean;
}

/** Pick the next question: the requested level, nearest level if that one is used up. */
export function pickQuestion(bank: QuestionBank, level: number, used: Set<string>): BankQuestion | null {
  const left = bank.questions.filter((q) => !used.has(q.text));
  if (!left.length) return null;
  // Nearest level first; at the same distance the easier side; otherwise the bank's own order (the sort is stable),
  // so a planner can put the question someone is most likely to hear first.
  const above = (q: BankQuestion) => (levelOf(q.difficulty) > level ? 1 : 0);
  const byDistance = [...left].sort((a, b) => Math.abs(levelOf(a.difficulty) - level) - Math.abs(levelOf(b.difficulty) - level) || above(a) - above(b));
  return byDistance[0];
}
