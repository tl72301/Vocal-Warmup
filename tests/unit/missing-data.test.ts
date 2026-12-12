import { describe, expect, it } from "vitest";
import { isComplete, missingParts, partialParts, scoreSession, type Answer } from "@/lib/scoring/score";

/**
 * Missing data is never a judgment: what wasn't measured is said, and a score
 * built on part of the data isn't set beside complete ones.
 */

const answers = (words: number | null): Answer[] => [1, 2, 3].map(() => ({ round: "game", responseSec: 1, words, speechSec: 10, spanSec: 10, longPauses: 0 }));
const sprints = [{ category: "fruit", count: 15, durationSec: 30 }];

describe("Flow without word counts", () => {
  it("with words: the full score, complete", () => {
    const card = scoreSession({ mode: "quick", answers: answers(10), sprints, opener: null });
    expect(card.warmup).toBe(88);
    expect(isComplete("quick", card)).toBe(true);
    expect(partialParts("quick", card)).toEqual([]);
  });

  it("without them: Flow is from pauses only, marked partial, and not compared as a best", () => {
    const card = scoreSession({ mode: "quick", answers: answers(null), sprints, opener: null });
    // The number isn't rewritten (stored scores keep theirs); what changes is what it's compared with.
    expect(card.sub.flow).toBe(100);
    expect(card.paceWpm).toBeNull();
    expect(partialParts("quick", card)).toEqual(["flow"]);
    expect(missingParts("quick", card)).toEqual([]);
    expect(isComplete("quick", card)).toBe(false);
  });

  it("missing words are never counted as zero", () => {
    const card = scoreSession({ mode: "quick", answers: [...answers(10).slice(0, 2), { ...answers(null)[0] }], sprints, opener: null });
    // Pace from the two answers with words only (60 wpm), not from 20 words over 30 s.
    expect(card.paceWpm).toBe(60);
  });

  it("the three-answer minimum still holds", () => {
    const card = scoreSession({ mode: "quick", answers: answers(null).slice(0, 2), sprints, opener: null });
    expect(card.warmup).toBeNull();
  });
});

import { answersFromLog } from "@/lib/scoring/from-log";
import type { LogEvent } from "@/lib/events/log";

describe("each transcript fragment counts toward one answer", () => {
  // Two one-word replies, with a partner turn between them (4–5 s).
  const base = (lateFirst: boolean): LogEvent[] => [
    { t: 0, type: "note", data: { round: "game" } },
    { t: 0, type: "ai_audio_start", at: 0 },
    { t: 2000, type: "ai_audio_end", at: 2 },
    { t: 2500, type: "speech_start", at: 2.5 },
    { t: 2600, type: "response_start", at: 2.5, data: { seconds: 0.5 } },
    { t: 3000, type: "speech_end", at: 3 },
    { t: lateFirst ? 4300 : 3200, type: "user_transcript", data: { text: "Yes." } },
    { t: 4000, type: "ai_audio_start", at: 4 },
    { t: 4500, type: "ai_transcript", data: { words: 5, q: true } },
    { t: 5000, type: "ai_audio_end", at: 5 },
    { t: 5500, type: "speech_start", at: 5.5 },
    { t: 5600, type: "response_start", at: 5.5, data: { seconds: 0.5 } },
    { t: 5800, type: "user_transcript", data: { text: "Sure." } },
    { t: 6000, type: "speech_end", at: 6 },
  ];
  const sorted = (l: LogEvent[]) => [...l].sort((a, b) => a.t - b.t);

  it("a reply transcribed just after the partner's turn goes to that reply, not also to the one before", () => {
    expect(answersFromLog(sorted(base(false))).map((a) => a.words)).toEqual([1, 1]);
  });

  it("a late fragment of the first reply, arriving while the partner speaks, stays with the first reply", () => {
    expect(answersFromLog(sorted(base(true))).map((a) => a.words)).toEqual([1, 1]);
  });
});
