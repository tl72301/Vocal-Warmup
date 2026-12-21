"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { MIN_EXTRA_SEC, MIN_FULL_SESSION_SEC, MODES, END_BEFORE_EVENT_SEC } from "@/lib/conductor/plan";
import { KEY_POINT_LABEL, keyPointState } from "@/lib/drills/points";
import { useSettings } from "@/lib/settings";
import { answersFromLog, heardSecFromLog, openerFromLog } from "@/lib/scoring/from-log";
import { PART_NAMES, missingParts, partialParts } from "@/lib/scoring/score";
import { updateSession } from "@/lib/store/db";
import { downloadNumbers } from "@/lib/store/export";
import type { SessionResults, Snapshot } from "@/lib/session/controller";
import { Arrow, Check } from "@/components/seam/Icons";
import { TopBar } from "@/components/seam/TopBar";
import { Zip, type ZipAnswer } from "@/components/seam/Zip";
import s from "@/components/seam/seam.module.css";
import { clock } from "./VocalWarmup";

const SUBS = [
  { key: "speed", name: "Speed", hint: "Getting going after a natural pause: up to 2.5 seconds counts in full", from: ["game"] },
  { key: "flow", name: "Flow", hint: "Your pace, and few long pauses", from: ["game"] },
  { key: "recall", name: "Recall", hint: "Items named in the sprint, as accepted by an automatic check", from: ["speed"] },
] as const;

/** A minute or so for the mic check and the countdown before another warm-up. */
const SETUP_SEC = 60;
/**
 * Less speech than this heard in a whole session whose spoken rounds ran: the microphone
 * may not have picked them up. Only then does the screen mention the microphone.
 */
const HEARD_MIN_SEC = 2;

/**
 * The end of a warm-up. What everyone sees: how much time is left before the
 * event, a headline that fits what ran, their own points as reminders, and a
 * calm way to leave. Nothing here is a verdict.
 *
 * The measurements (the Warm-up score, the pause before each answer drawn as a
 * closing zip, the sub-scores, the opening's length, drill counts and which
 * points Lock in heard) wait behind "Review this warm-up": a tap by someone who
 * wants them, with or without a start time. Settings can show them right away
 * instead. Nothing that waits is given away by what doesn't: no number in the
 * headline, no list of missed points, no offer that only a low score brings.
 * Proof mode's number checks don't wait: they were asked for. Never red, never
 * "poor". The Warm-up gain isn't shown: it compares small talk with real
 * questions, so it leaned negative after good warm-ups. It is still computed
 * and in "Download my numbers".
 */
export function Summary({ snap, onAgain, onExtra, reviewed = false }: { snap: Snapshot; onAgain: () => void; onExtra: () => void; /** Open with the measurements showing (the screen gallery). */ reviewed?: boolean }) {
  const settings = useSettings();
  const [reveal, setReveal] = useState(reviewed);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    // The event's start can pass while this screen is open, or while the tab is in the background.
    const tick = () => setNow(Date.now());
    const id = setInterval(tick, 15000);
    document.addEventListener("visibilitychange", tick);
    window.addEventListener("focus", tick);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", tick);
      window.removeEventListener("focus", tick);
    };
  }, []);

  const r = snap.results;
  if (!r) return null;
  const card = r.scorecard;
  const eventWord = MODES.find((m) => m.id === r.mode)?.event ?? "event";
  const early = r.reason === "user_ended";
  const wrapped = r.reason === "wrapped_up";
  // The event came too close before round one could start (the plan is checked again then): nothing ran.
  const tooLate = r.reason === "too_late";
  const rest = r.kind === "rest";
  const ran = (ids: readonly string[]) => ids.some((id) => r.roundsRun.includes(id));
  const lockInOnly = r.planKind === "lockin-only" && ran(["lockin"]);
  const extra = r.planKind === "extra";
  const toEvent = r.eventStartsAtMs === null ? Infinity : (r.eventStartsAtMs - END_BEFORE_EVENT_SEC * 1000 - now) / 1000;
  const extraFits = toEvent >= MIN_EXTRA_SEC;
  const againFits = toEvent >= MIN_FULL_SESSION_SEC + SETUP_SEC;
  // Settings (on by default): the measurements wait until they ask for them, whether or not an event is ahead.
  const hidden = settings.hideScore && !reveal;
  const beforeEvent = r.eventStartsAtMs !== null && now < r.eventStartsAtMs;
  // Offered to anyone with the time for it, whatever was measured: an offer made only after a low score would give the score away.
  const offerExtra = !rest && !tooLate && !lockInOnly && !extra && extraFits && ran(["speed", "game"]);
  const showNow = () => {
    setReveal(true);
    // History and Home show it from now on, too.
    if (r.sessionId) void updateSession(r.sessionId, { scoreShown: true });
  };
  // A score missing a part its mode weighs isn't set beside complete ones as a best.
  const missing = missingParts(r.mode, card).map((k) => PART_NAMES[k]);
  // Flow from pauses alone: the words weren't transcribed this time.
  const partial = partialParts(r.mode, card).length > 0;
  const answers = zipAnswers(r);
  const measured = !rest && !tooLate && !lockInOnly;
  const analytics = measured && !hidden;
  // Which points Lock in heard is a measurement too: it waits with the rest.
  const pointsChecked = !rest && r.keyPoints.length > 0 && r.keyPointsCheck !== "none";
  // Something is there to review: a score or the reason there isn't one, timings, drill counts, or the points check.
  const reviewable = !tooLate && !rest && (pointsChecked || (measured && (ran(["game", "speed"]) || answers.length > 0)));
  // Signal evidence, not a guess: spoken rounds ran and next to nothing was heard from the microphone.
  const unheard = !rest && !tooLate && ran(["loosen", "game", "lockin"]) && r.ranSec >= 60 && !r.log.some((e) => e.type === "response_start") && heardSecFromLog(r.log) < HEARD_MIN_SEC;
  const digits = (n: number | null) => (n === null ? "not measured" : n === 0 ? "none right" : `${n} digits`);
  // Why a sub-score is empty: its round didn't run, or it ran and nothing was measured.
  const why = (sub: (typeof SUBS)[number]) => (!ran(sub.from) ? "Not part of this session" : "Not measured this time");
  // The opening's length, as information: it isn't part of the score.
  const opening = rest ? null : openerFromLog(r.log, r.mode);
  const quick = answers.filter((a) => a.round === "speed").map((a) => a.sec);
  const stored = r.saveState === "saved" || r.saveState === "saving";

  let headline: string;
  let lead: string;
  if (tooLate) {
    headline = "Almost time.";
    lead = `Your ${eventWord} is very close, so there wasn't time for a warm-up before it. Take a breath: you're ready.`;
  } else if (rest) {
    headline = "Rested.";
    lead = "A rest session: the same two number checks, with quiet time between instead of a warm-up. It's what your warm-ups are compared with.";
  } else if (lockInOnly) {
    headline = "You've said it out loud.";
    lead = r.keyPoints.length ? "That was the short version of a warm-up. Your points are below: take them in with you." : "That was the short version of a warm-up. Go in and say it the way you just did.";
  } else if (unheard) {
    headline = "Thanks for warming up.";
    lead = "Almost nothing reached the app from your microphone this time. If you were talking, check it before your next warm-up.";
  } else if (extra) {
    headline = "Two more minutes, done.";
    lead = "A little more quick talking, and you're set. Take a breath.";
  } else if (early) {
    // Their call, and no verdict on it: whatever they did was out loud, which is the point.
    headline = "Thanks for warming up.";
    lead = r.keyPoints.length ? "You stopped early, and you've been talking out loud all the same. Your points are below." : "You stopped early, and you've been talking out loud all the same. Take a breath.";
  } else {
    // The same close whatever was measured: the measurements are for those who ask.
    headline = "You're warmed up.";
    const goIn = r.eventStartsAtMs !== null || r.mode !== "quick";
    lead = r.keyPoints.length ? `Your points are below. Take one last look${goIn ? " before you go in" : ""}.` : goIn ? "Take a breath before you go in." : "Take a breath. You're good to go.";
  }

  // Why there's no Warm-up score, for someone who asked to see the measurements: what was and wasn't measured, never a guess at fault.
  const noScore =
    card.warmup !== null || !measured || extra
      ? null
      : !ran(["game"])
        ? "There's no Warm-up score this time: it comes from the questions after the drills, and this warm-up ended before them."
        : "There's no Warm-up score this time: it needs three measured answers after your opening, and this warm-up had fewer. Longer answers mean fewer of them, and that's fine.";

  // Their own reminders, always in sight. Which ones Lock in heard is shown only once they review.
  const marks = pointsChecked && !hidden;
  const points = !rest && r.keyPoints.length > 0 && (
    <div className={s.section}>
      <h2 className={s.label}>{lockInOnly || marks ? "What you meant to land" : "Your points"}</h2>
      <ul className={s.keyPoints} aria-label="Key points">
        {r.keyPoints.map((k) => {
          const state = !marks ? null : keyPointState(k.said, r.keyPointsCheck);
          return (
            <li key={k.point} data-state={state ?? "plain"}>
              {state ? (
                <span className={s.tickBox} data-done={state === "heard"} data-state={state} aria-hidden>
                  <Check />
                </span>
              ) : null}
              <span>
                {k.point}
                {state && <span className={s.pointState}>{KEY_POINT_LABEL[state]}</span>}
              </span>
            </li>
          );
        })}
      </ul>
      {marks && (
        <p className={s.fine} style={{ marginTop: 8 }} aria-live="polite">
          {r.keyPointsCheck === "checking"
            ? "Checking which of your points Lock in heard…"
            : r.keyPointsCheck === "unavailable"
              ? "These couldn't be checked this time. That says nothing about what you said."
              : r.keyPointsCheck === "checked"
                ? "Checked against what you said in Lock in, by an automatic yes/no check. A point said in other words can be missed."
                : ""}
        </p>
      )}
    </div>
  );

  return (
    <main className={s.root} data-screen tabIndex={-1} aria-label="Scorecard">
      <section className={`${s.partner} ${s.block}`}>
        <div className={s.col}>
          <TopBar>
            <nav className={s.nav} aria-label="Sections">
              <Link className={s.navLink} href="/history">
                History
              </Link>
            </nav>
          </TopBar>
          <p className={s.body} style={{ marginTop: 18, fontWeight: 600 }}>
            {tooLate ? "Too close to start" : wrapped ? "Wrapped up early" : early ? "Ended early" : "On time"}
            {r.beforeEventSec !== null && r.beforeEventSec > 0 && ` · ${clock(r.beforeEventSec)} before your ${eventWord}`}
          </p>
          <h1 className={s.display} style={{ margin: "14px 0 10px" }}>
            {headline}
          </h1>
          <p className={s.body}>{lead}</p>
          {points}
          <p className={s.body} style={{ marginTop: 20 }} data-leave>
            You&apos;re done. Close this page whenever you&apos;re ready.
            {r.saveState === "saved" && " This session is kept on this device."}
            {r.saveState === "failed" && " This session couldn't be stored on this device (storage may be off or full), so it won't be in History."}
          </p>
        </div>
      </section>

      {analytics && <Zip answers={answers} />}

      <section className={`${s.you} ${s.block}`} style={{ flex: 1 }}>
        <div className={s.col}>
          {analytics && answers.length > 1 && (
            <p className={s.fine} style={{ paddingTop: 12 }}>
              The pause before each answer, first at the top. A beat to think isn&apos;t a worse answer: up to two and a half seconds counts in full, and only a longer pause counts for less.
            </p>
          )}

          {hidden && reviewable && (
            <div className={s.section} data-review>
              <p className={s.body}>
                {beforeEvent
                  ? stored
                    ? `The numbers from this warm-up are saved for after your ${eventWord}.`
                    : `The numbers from this warm-up are held back until your ${eventWord} starts. They're only on this screen.`
                  : "The numbers from this warm-up are here if you want them. There's no need to look."}
              </p>
              <button className={s.text} style={{ paddingLeft: 0 }} onClick={showNow}>
                {beforeEvent ? "Review them now" : "Review this warm-up"}
              </button>
            </div>
          )}

          {analytics && noScore && (
            <p className={s.body} style={{ marginTop: 22 }}>
              {noScore}
            </p>
          )}

          {analytics && extra && quick.length > 0 && (
            <p className={s.body} style={{ marginTop: 22 }}>
              <span className={s.num}>{quick.length}</span> quick {quick.length === 1 ? "answer" : "answers"}; you usually started in about <span className={s.num}>{median(quick).toFixed(1)}</span> s.
            </p>
          )}

          {card.warmup !== null &&
            !extra &&
            (hidden ? null : (
              <div className={s.scoreRow} style={{ marginTop: 22 }}>
                <b>{card.warmup}</b>
                <p>
                  <strong>Warm-up score</strong>
                  <br />
                  {missing.length > 0
                    ? `${missing.join(" and ")} wasn't measured this time, so this score isn't compared with your best.`
                    : partial
                      ? "Flow comes from your pauses only this time (your words weren't transcribed), so this score isn't compared with your best."
                      : r.bests.warmup === null
                        ? "Something to compare your next warm-up with."
                        : r.bests.warmup >= card.warmup
                          ? (
                              <>
                                Your best so far: <span className={s.num}>{r.bests.warmup}</span>
                              </>
                            )
                          : "Your best so far"}
                  <br />
                  The app calculates it from {partial ? "response timing, pauses" : "response timing, pace, pauses"} and the word sprint in this warm-up. It&apos;s for comparing your warm-ups, not a measure of how your {eventWord} will go.
                </p>
              </div>
            ))}

          {analytics && !extra && (card.warmup !== null || SUBS.some((sub) => card.sub[sub.key] !== null)) && (
            <ul className={s.subs} aria-label="Sub-scores">
              {SUBS.map((sub) => {
                const { key, name, hint } = sub;
                const v = card.sub[key];
                const off = v === null || card.weights[key] <= 0;
                return (
                  <li key={key} data-off={off}>
                    <p className={s.subHead}>
                      <span>{name}</span>
                      <span>{off ? "" : v}</span>
                    </p>
                    <span className={s.subBar} role="img" aria-label={off ? `${name}: ${why(sub).toLowerCase()}` : `${name}: ${v} out of 100`}>
                      <i style={{ transform: `scaleX(${off ? 0 : (v as number) / 100})` }} />
                    </span>
                    <p className={s.subHint}>{off ? why(sub) : hint}</p>
                  </li>
                );
              })}
            </ul>
          )}

          {opening && analytics && (
            <p className={s.body} style={{ marginTop: 16 }}>
              Your opening ran <span className={s.num}>{clock(opening.seconds)}</span>. You were aiming for <span className={s.num}>{clock(opening.window[0])}</span> to{" "}
              <span className={s.num}>{clock(opening.window[1])}</span>. It isn&apos;t part of the score.
            </p>
          )}

          {analytics && r.sprints.length > 0 && (
            <p className={s.body} style={{ paddingTop: 20 }}>
              {r.sprints.map((sp, i) => (
                <span key={i}>
                  {i > 0 && " · "}
                  {sp.category[0].toUpperCase() + sp.category.slice(1)}: <span className={s.num}>{sp.count}</span> named
                </span>
              ))}
            </p>
          )}

          {r.proof && (
            <div className={s.section}>
              <h2 className={s.label}>Number check · digits said backwards</h2>
              <p className={s.keyPoints} style={{ display: "block" }}>
                Before: <span className={s.num}>{digits(r.proof.before)}</span>
                <br />
                After: <span className={s.num}>{digits(r.proof.after)}</span>
              </p>
              <p className={s.fine} style={{ marginTop: 8 }}>
                One session can&apos;t show much either way. <Link href="/history">History</Link> sets your warm-ups beside your rest sessions.
              </p>
            </div>
          )}

          {(offerExtra || againFits) && (
            <div className={s.actions}>
              {offerExtra && (
                <button className={s.outline} onClick={onExtra}>
                  Two more minutes of speed round
                </button>
              )}
              {againFits && (
                <button className={s.outline} onClick={onAgain}>
                  {rest ? "Back to warm-ups" : "Warm up again"} <Arrow />
                </button>
              )}
            </div>
          )}
          <p className={s.fine} style={{ paddingTop: 16 }}>
            {r.saveState === "failed" ? "This session isn't stored, so it isn't in your download. " : "Your scores and transcripts are stored only on this device. "}
            <button className={s.text} style={{ padding: 0, minHeight: 0 }} onClick={() => void downloadNumbers()}>
              Download my numbers
            </button>
          </p>
        </div>
      </section>
    </main>
  );
}

function median(xs: number[]): number {
  const a = [...xs].sort((x, y) => x - y);
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

/** Each measured answer with the round it came from. */
function zipAnswers(r: SessionResults): ZipAnswer[] {
  // The same answers the score uses: measured in real time, without "mm-hm" carry-ons, number checks or anything said while paused.
  // The opening isn't one of them: it is theirs to begin when they're ready.
  return answersFromLog(r.log, r.thresholds, r.mode)
    .filter((a) => !a.opening)
    .map((a) => ({ sec: a.responseSec, round: a.round }));
}
