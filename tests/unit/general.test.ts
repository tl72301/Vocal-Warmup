import { describe, expect, it } from "vitest";
import { generalBank } from "@/content/game";
import { gameNext, gameStart, roundInstruction, voiceBackground } from "@/content/rounds";
import { GameSpeed, SECOND_TAKE_MIN_LEFT_SEC, shownPrompt, type GameStep, type Prompt } from "@/lib/game/game-speed";
import { QUESTION_SETS, SET_LABEL, SITUATIONS, readCue, situationOf } from "@/lib/plan/cue";
import { DIFFICULTY } from "@/lib/plan/types";
import { DEFAULT_THRESHOLDS } from "@/lib/scoring/score";

/**
 * A general warm-up starts with no setup. Its later questions fit the kind of
 * moment the app can tell is ahead (from a few typed words, or what was said
 * in the chat) and work on their own when it can't tell anything.
 */

describe("reading the kind of moment from a few words, on the device", () => {
  const typed: [string, string | null][] = [
    ["best man speech", "speech"],
    ["wedding toast", "speech"],
    ["eulogy for grandpa", "speech"],
    ["job interview", "interview"],
    ["Interview at 2", "interview"],
    ["project update", "update"],
    ["standup", "update"],
    ["all-hands", "update"],
    ["investor pitch", "talk"],
    ["conference talk", "talk"],
    ["presentation to the board", "talk"],
    ["difficult conversation", "conversation"],
    ["ask for a raise", "conversation"],
    ["a talk with my landlord", "conversation"],
    ["oral exam", "exam"],
    ["thesis defense", "exam"],
    // Not a kind of moment the app has questions for: no guess.
    ["recital", null],
    ["Friday", null],
    ["date night", null],
    ["meeting", null],
    // Words that only look like one.
    ["speech therapy", null],
    ["stand-up comedy set", null],
    ["interviewing a candidate", null],
    // Two kinds at once: no guess.
    ["interview presentation", null],
    ["", null],
  ];
  it.each(typed)("%j → %s", (text, want) => {
    expect(situationOf(text)).toBe(want);
  });

  it("what they say they don't have, or already had, isn't what's ahead", () => {
    expect(situationOf("I don't have an interview or anything")).toBeNull();
    expect(situationOf("not a presentation, just a chat")).toBeNull();
    expect(situationOf("I had an interview yesterday")).toBeNull();
    expect(situationOf("no exam today")).toBeNull();
  });

  it("typed comes first, then what they said; a note the app can't place, or a start time, still means something is ahead", () => {
    expect(readCue({ typed: "toast", said: ["I have a job interview"] })).toEqual({ set: "speech", from: "typed" });
    expect(readCue({ typed: "Friday", said: ["I have a job interview at two"] })).toEqual({ set: "interview", from: "said" });
    expect(readCue({ typed: "Friday" })).toEqual({ set: "ahead", from: "typed" });
    expect(readCue({ hasEventTime: true })).toEqual({ set: "ahead", from: "time" });
    expect(readCue({})).toEqual({ set: "open", from: "none" });
    expect(readCue({ said: ["nothing really, just trying this out"] })).toEqual({ set: "open", from: "none" });
  });

  it("only the start of what they said counts: it answers what they're getting ready for; later small talk doesn't", () => {
    const chat = `${"well you know I like hiking and cooking and my dog ".repeat(8)} and once I gave a presentation`;
    expect(readCue({ said: [chat] }).set).toBe("open");
    expect(readCue({ said: ["um so I'm giving a presentation to the leadership team", chat] }).set).toBe("talk");
  });

  it("what the partner is told is one of a few fixed phrases", () => {
    for (const s of SITUATIONS) expect(SET_LABEL[s]).toMatch(/^(a|an) [a-z ]+$/);
    expect(SET_LABEL.open).toBe("");
    expect(SET_LABEL.ahead).toBe("");
  });
});

describe("the built-in sets", () => {
  it("the first prompts are the ones each kind of moment starts with", () => {
    expect(generalBank("interview").opener).toBe("Tell me a little about yourself.");
    expect(generalBank("speech").opener).toBe("Say your first line as if everyone just turned to listen.");
    expect(generalBank("update").opener).toBe("Give me the headline you want the team to hear.");
    expect(generalBank("conversation").opener).toBe("How would you open the conversation?");
    expect(generalBank("interview").openerFollowUp).toBe("What's one example that shows that?");
    expect(generalBank("update").openerFollowUp).toBe("What do you need from them?");
    expect(generalBank("conversation").openerFollowUp).toBe("What would you like to happen next?");
    // Nothing known: no opening is asked for; the round starts on a question anyone can answer.
    const open = generalBank("open");
    expect(open.opener).toBe("");
    expect(open.questions[0]).toMatchObject({ text: "Tell me about something you've enjoyed lately.", followUps: ["What would make me want to try it?"] });
  });

  it.each(QUESTION_SETS)("%s: every level, nothing asked twice, no numbers asked for, and nobody is asked what's ahead again", (set) => {
    const b = generalBank(set);
    for (const d of DIFFICULTY) expect(b.questions.filter((x) => x.difficulty === d).length).toBeGreaterThanOrEqual(2);
    const all = [b.opener, b.openerFollowUp ?? "", ...b.questions.flatMap((x) => [x.text, ...x.followUps])].filter(Boolean);
    expect(new Set(b.questions.map((x) => x.text)).size).toBe(b.questions.length);
    for (const t of all) {
      expect(t).not.toMatch(/what('s| is) (coming up|ahead)|what are you (getting ready|preparing) for/i);
      expect(t.length).toBeLessThanOrEqual(90);
    }
    if (set !== "interview" && set !== "talk") for (const t of all) expect(t).not.toMatch(/\bnumber\b/i);
  });

  it("the open set never assumes something is ahead", () => {
    const b = generalBank("open");
    for (const x of b.questions) for (const t of [x.text, ...x.followUps]) expect(t).not.toMatch(/\b(interview|speech|talk|audience|meeting|exam|they'll|the room|when (it|this) starts)\b/i);
  });

  it("a different first prompt and a different order on each visit; the same questions", () => {
    for (const set of QUESTION_SETS) {
      const firsts = [0, 1, 2].map((v) => {
        const b = generalBank(set, v);
        return b.opener || b.questions.find((x) => x.difficulty === "easy")!.text;
      });
      expect(new Set(firsts).size).toBe(3);
      const a = generalBank(set, 0).questions.map((x) => x.text).sort();
      const c = generalBank(set, 7).questions.map((x) => x.text).sort();
      expect(c).toEqual(a);
    }
  });
});

const prompts = (steps: GameStep[]): Prompt[] => steps.flatMap((s) => (s.type === "ask" || s.type === "queue" ? [s.prompt] : []));

/** A round where each answer starts `start` s after the voice, with `left` seconds of the round remaining at each. */
function round(set: Parameters<typeof generalBank>[0], left: number[], start = 2.6): Prompt[] {
  const g = new GameSpeed({ mode: "quick", bank: generalBank(set), thresholds: DEFAULT_THRESHOLDS, sharpSec: null, openerWindow: null });
  const out = prompts(g.start(0));
  let t = 4;
  for (const l of left) {
    out.push(...prompts(g.tick({ now: t, userSpeaking: false, aiSpeaking: false, aiLastEnd: t - 0.5, progress: 0.5, roundProgress: 0.3, roundLeftSec: l })));
    out.push(...prompts(g.onResponse(start, t + start)));
    t += 14;
  }
  return out;
}

describe("Game speed on a general set: one follow-up on what they said, at most one second take", () => {
  it("a first line, then a follow-up the voice makes from their words, then a second take only if a detail came up", () => {
    const [first, followUp, take, next] = round("speech", [100, 85, 70]);
    expect(first).toMatchObject({ kind: "opener", text: "Say your first line as if everyone just turned to listen." });
    expect(followUp).toMatchObject({ kind: "follow_up", free: true, text: "What little detail in it makes you smile?" });
    expect(take).toMatchObject({ kind: "second_take", takeOf: "their first line" });
    // What the voice asks if no clear detail came up is the next question, and it is never asked again.
    expect(next.kind).toBe("question");
    expect(next.text).not.toBe(take.text);
  });

  it("nothing known: the first question gets the follow-up", () => {
    const [first, followUp, take] = round("open", [100, 85]);
    expect(first).toMatchObject({ kind: "question", text: "Tell me about something you've enjoyed lately." });
    expect(followUp).toMatchObject({ kind: "follow_up", free: true, text: "What would make me want to try it?" });
    expect(take.kind).toBe("second_take");
  });

  it("no second take when it would crowd the finish: the next question instead", () => {
    const [, followUp, next] = round("speech", [70, SECOND_TAKE_MIN_LEFT_SEC - 1]);
    expect(followUp.kind).toBe("follow_up");
    expect(next.kind).toBe("question");
  });

  it("one second take a round, and later follow-ups never lead to another", () => {
    const all = round("update", [200, 190, 180, 170, 160, 150, 140, 130]);
    expect(all.filter((p) => p.kind === "second_take")).toHaveLength(1);
    // Follow-ups go on, each on what was just said, at most every second question.
    expect(all.filter((p) => p.kind === "follow_up").length).toBeGreaterThanOrEqual(2);
    expect(new Set(all.map((p) => p.text)).size).toBe(all.length);
  });

  it("a slow start on the first question: no follow-up digging in, and no second take later", () => {
    const all = round("open", [200, 190, 180, 170], 4.5);
    expect(all[1].kind).toBe("question");
    expect(all.some((p) => p.kind === "second_take")).toBe(false);
  });

  it("the screen never shows words the voice isn't going to say", () => {
    const [first, followUp, take] = round("speech", [100, 85]);
    expect(shownPrompt(first)).toBe(first.text);
    expect(shownPrompt(followUp)).toBe("Your partner picks up on what you just said.");
    expect(shownPrompt(take)).toBe("Your partner picks up on what you just said.");
  });
});

describe("what the voice is told", () => {
  const q: Prompt = { kind: "question", text: "Who's it for?", level: 1 };

  it("it comes back from the drills with a few warm words and the question: no round is named or explained", () => {
    for (const set of QUESTION_SETS) {
      const b = generalBank(set);
      const first: Prompt = b.opener ? { kind: "opener", text: b.opener, level: 2 } : { kind: "question", text: b.questions[0].text, level: 2 };
      const t = gameStart("quick", first, { resumed: false, hold: b.openerStyle, set });
      expect(t).toMatch(/Pick the conversation back up in a few warm words, then ask: "/);
      expect(t).toMatch(/Don't announce a new part or explain what's coming/);
      expect(t).not.toMatch(/time for game speed/i);
      expect(t).toMatch(/Do not say round names/);
      if (SET_LABEL[set]) expect(t).toContain(`What's ahead for them: ${SET_LABEL[set]}. Don't ask them again what it is.`);
    }
    expect(gameStart("quick", q, { resumed: false, set: "open" })).toMatch(/Nothing is known about what's ahead for them, and nothing needs to be: don't ask\./);
    expect(gameStart("quick", q, { resumed: false, set: "open" })).not.toMatch(/about what's ahead\. Ask each/);
  });

  it("a first line is answered when they stop; a whole opening is waited for through its pauses", () => {
    const line = gameStart("quick", { kind: "opener", text: "Say your first line.", level: 2 }, { resumed: false, hold: "line", set: "speech" });
    expect(line).toMatch(/Speak once they clearly stop/);
    expect(line).not.toMatch(/even long ones/);
    const full = gameStart("quick", { kind: "opener", text: "Tell me a little about yourself.", level: 2 }, { resumed: false, hold: "full", set: "interview" });
    expect(full).toMatch(/Stay completely silent while they speak and through their pauses, even long ones/);
    // With no style given, the mode decides as before.
    expect(gameStart("quick", { kind: "opener", text: "x", level: 2 }, { resumed: false })).toMatch(/Speak once they clearly stop/);
    expect(gameStart("presentation", { kind: "opener", text: "x", level: 2 }, { resumed: false })).toMatch(/even long ones/);
  });

  it("the follow-up is made from what they said, with the planned one for when nothing stands out", () => {
    const f: Prompt = { kind: "follow_up", text: "What do you need from them?", level: 2, free: true };
    expect(gameNext(f)).toBe(`Next, once they finish this answer: ask one short follow-up about something specific they just said, in your own words. If nothing stands out, ask: "What do you need from them?"`);
    expect(gameNext(f, false, { afterOpening: true, hold: "line" })).toMatch(/once they've said their opening line and clearly stopped.*thank them for it in a few words and ask one short follow-up/);
    expect(gameNext(f, false, { afterOpening: true, hold: "full" })).toMatch(/finished their whole opening.*thank them warmly for the opening in a few words and ask one short follow-up/);
    // A planned follow-up (questions written from their notes) is asked as written.
    expect(gameNext({ kind: "follow_up", text: "How many families?", level: 2 })).toMatch(/ask this short follow-up about what they just said: "How many families\?"/);
  });

  it("a second take is an invitation, once, never a correction, and only when a clear detail came up", () => {
    const t = gameNext({ kind: "second_take", text: "Who's it for?", level: 1, takeOf: "their first line" }, false, { afterOpening: true, hold: "line" });
    expect(t).toMatch(/if it gave you a clear, concrete detail, invite one short second take: ask them to say their first line once more, with that detail in it/);
    expect(t).toMatch(/never as a correction, and don't ask for a third/);
    expect(t).toMatch(/If no clear detail came up, skip the second take and ask: "Who's it for\?"/);
  });

  it("a voice that joins after the drills is told the kind of moment in the app's words, and not to ask again", () => {
    const t = voiceBackground(SET_LABEL.speech, true);
    expect(t).toMatch(/don't greet them again or ask again what they're getting ready for/);
    expect(t).toMatch(/Background on what they're preparing for: a speech or a toast$/);
    expect(voiceBackground("", true)).not.toMatch(/Background/);
  });

  it("Lock in names their kind of moment; with nothing known it asks for one thing they'd like to say well today", () => {
    const lock = (set: Parameters<typeof generalBank>[0]) => roundInstruction("quick", "lockin", { first: false, keyPoints: [], lockInSec: 45, set });
    expect(lock("speech")).toMatch(/the one thing they most want to land in their speech/);
    expect(lock("conversation")).toMatch(/land in their conversation/);
    expect(lock("ahead")).toMatch(/land in their big moment/);
    expect(lock("open")).toMatch(/the one thing they'd most like to say well today, just as they'd say it/);
    expect(lock("open")).not.toMatch(/big moment|in the room/);
    expect(lock("open")).toMatch(/end with the words "You're ready\."/);
  });
});

describe("the microphone is mentioned only on evidence from its signal", () => {
  const ev = (type: string, at: number) => ({ t: at * 1000, type, at }) as never;
  it("counts the speech the detector heard, whatever was or wasn't scored", async () => {
    const { heardSecFromLog } = await import("@/lib/scoring/from-log");
    expect(heardSecFromLog([])).toBe(0);
    expect(heardSecFromLog([ev("speech_start", 10), ev("speech_end", 10.8), ev("speech_start", 30), ev("speech_end", 30.4)])).toBeCloseTo(1.2);
    // Three long answers: plenty heard, even though too few answers for a score.
    expect(heardSecFromLog([ev("speech_start", 10), ev("speech_end", 40), ev("speech_start", 45), ev("speech_end", 70)])).toBe(55);
    // A start with no end (the session ended mid-word) adds nothing rather than a guess.
    expect(heardSecFromLog([ev("speech_start", 10)])).toBe(0);
  });
});
