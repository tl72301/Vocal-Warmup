"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { MIN_EXTRA_SEC, MODES, END_BEFORE_EVENT_SEC, type RoundId } from "@/lib/conductor/plan";
import { useSettings } from "@/lib/settings";
import { answersFromLog, openerFromLog } from "@/lib/scoring/from-log";
import { PART_NAMES, missingParts } from "@/lib/scoring/score";
import { updateSession } from "@/lib/store/db";
import { downloadNumbers } from "@/lib/store/export";
import type { Snapshot } from "@/lib/session/controller";
import { Arrow, Check } from "@/components/seam/Icons";
import { TopBar } from "@/components/seam/TopBar";
import { Zip, type ZipAnswer } from "@/components/seam/Zip";
import s from "@/components/seam/seam.module.css";
import { clock } from "./VocalWarmup";

const SUBS = [
  { key: "speed", name: "Speed", hint: "How quickly you started answering", from: ["game"] },
  { key: "flow", name: "Flow", hint: "Pace and few long pauses", from: ["game"] },
  { key: "recall", name: "Recall", hint: "Items named in the sprint", from: ["speed"] },
] as const;

/**
 * The scorecard. It opens with "You're warmed up.", then the
 * Warm-up score, the four sub-score bars, the pause before each answer drawn
 * as a closing zip, and the key points large enough to read in a waiting room.
 * Never red, never "poor"; under 50 with time to spare it offers two more
 * minutes of speed round. The Warm-up gain isn't shown:
 * it compares small talk with real questions, so it leaned negative after
 * good warm-ups. It is still computed and in "Download my numbers".
 */
export function Summary({ snap, onAgain, onExtra }: { snap: Snapshot; onAgain: () => void; onExtra: () => void }) {
  const settings = useSettings();
  const [reveal, setReveal] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(id);
  }, []);

  const r = snap.results;
  if (!r) return null;
  const card = r.scorecard;
  const eventWord = MODES.find((m) => m.id === r.mode)?.event ?? "event";
  const early = r.reason === "user_ended";
  const wrapped = r.reason === "wrapped_up";
  // The event came too close before round one could start (the plan is checked again then): nothing ran.
  const tooLate = r.reason === "too_late";
  const extraFits = r.eventStartsAtMs === null || (r.eventStartsAtMs - END_BEFORE_EVENT_SEC * 1000 - now) / 1000 >= MIN_EXTRA_SEC;
  // Settings: keep the score out of sight until the event has started.
  const hidden = settings.hideScore && !reveal && r.eventStartsAtMs !== null && now < r.eventStartsAtMs;
  // The offer is only made for a score under 50, so it waits until the score is shown.
  const offerExtra = !hidden && card.warmup !== null && card.warmup < 50 && extraFits && r.planKind !== "extra";
  const showNow = () => {
    setReveal(true);
    // History and Home show it from now on, too.
    if (r.sessionId) void updateSession(r.sessionId, { scoreShown: true });
  };
  // A score missing a part its mode weighs isn't set beside complete ones as a best.
  const missing = missingParts(r.mode, card).map((k) => PART_NAMES[k]);
  const answers = zipAnswers(r);
  const rest = r.kind === "rest";
  const digits = (n: number | null) => (n === null ? "not measured" : n === 0 ? "none right" : `${n} digits`);
  const ran = (ids: readonly string[]) => ids.some((id) => r.roundsRun.includes(id));
  // Why a sub-score is empty: its round didn't run, or it ran and nothing was measured.
  const why = (sub: (typeof SUBS)[number]) => (!ran(sub.from) ? "Not part of this session" : "Not measured this time");
  const scoredRoundsRan = ran(["game"]);
  // The opening's length, as information: it isn't part of the score.
  const opening = rest ? null : openerFromLog(r.log);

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
          {tooLate ? (
            <>
              <h1 className={s.display} style={{ margin: "14px 0 10px" }}>
                Almost time.
              </h1>
              <p className={s.body}>
                Your {eventWord} is very close, so there wasn&apos;t time for a warm-up before it. Take a breath: you&apos;re ready.
              </p>
            </>
          ) : rest ? (
            <>
              <h1 className={s.display} style={{ margin: "14px 0 10px" }}>
                Rested.
              </h1>
              <p className={s.body}>A rest session: the same two number checks, with quiet time between instead of a warm-up. It&apos;s what your warm-ups are compared with.</p>
            </>
          ) : card.warmup === null ? (
            <>
              <h1 className={s.display} style={{ margin: "14px 0 10px" }}>
                Thanks for warming up.
              </h1>
              <p className={s.body}>
                {scoredRoundsRan
                  ? "There's no score this time: it needs at least three answers in Game speed, and there weren't that many to measure. If you were talking, check that your microphone is working."
                  : "There's no score this time: it comes from your answers in Game speed, and the session didn't get that far."}
              </p>
            </>
          ) : (
            <>
              <h1 className={s.display} style={{ margin: "14px 0 10px" }}>
                You&apos;re warmed up.
              </h1>
              <p className={s.body}>{r.keyPoints.length ? "Your points are below. Take one last look before you go in." : "Take a breath before you go in."}</p>
            </>
          )}
        </div>
      </section>

      {!rest && <Zip answers={answers} />}

      <section className={`${s.you} ${s.block}`} style={{ flex: 1 }}>
        <div className={s.col}>
          {answers.length > 1 && !rest && (
            <p className={s.fine} style={{ paddingTop: 12 }}>
              The pause before each answer, first at the top. The narrower the light, the sooner you started.
            </p>
          )}

          {card.warmup !== null &&
            (hidden ? (
              <div className={s.section}>
                <p className={s.body}>Your Warm-up score is saved for after your {eventWord}.</p>
                <button className={s.text} style={{ paddingLeft: 0 }} onClick={showNow}>
                  Show it now
                </button>
              </div>
            ) : (
              <div className={s.scoreRow} style={{ marginTop: 22 }}>
                <b>{card.warmup}</b>
                <p>
                  <strong>Warm-up score</strong>
                  <br />
                  {missing.length > 0
                    ? `${missing.join(" and ")} wasn't measured this time, so this score isn't compared with your best.`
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
                  The same scale every time, and only ever compared with you.
                </p>
              </div>
            ))}

          {!hidden && !rest && (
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

          {opening && !hidden && (
            <p className={s.body} style={{ marginTop: 16 }}>
              Your opening ran <span className={s.num}>{clock(opening.seconds)}</span>. You were aiming for <span className={s.num}>{clock(opening.window[0])}</span> to{" "}
              <span className={s.num}>{clock(opening.window[1])}</span>. It isn&apos;t part of the score.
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

          {!rest && r.keyPoints.length > 0 && (
            <div className={s.section}>
              <h2 className={s.label}>What you meant to land</h2>
              <ul className={s.keyPoints} aria-label="Key points">
                {r.keyPoints.map((k) => (
                  <li key={k.point} data-said={k.said === null ? "unknown" : k.said}>
                    <span className={s.tickBox} data-done={k.said === true}>
                      <Check />
                    </span>
                    <span>
                      {k.point}
                      <span className={s.srOnly}>{k.said === null ? " (not checked)" : k.said ? " (said)" : " (not heard this time)"}</span>
                    </span>
                  </li>
                ))}
              </ul>
              {r.keyPoints.every((k) => k.said === null) && (
                <p className={s.fine} style={{ marginTop: 8 }}>
                  A check mark appears for each point Lock in hears.
                </p>
              )}
            </div>
          )}

          {r.sprints.length > 0 && (
            <p className={s.body} style={{ paddingTop: 20 }}>
              {r.sprints.map((sp, i) => (
                <span key={i}>
                  {i > 0 && " · "}
                  {sp.category[0].toUpperCase() + sp.category.slice(1)}: <span className={s.num}>{sp.count}</span> named
                </span>
              ))}
            </p>
          )}

          <div className={s.actions}>
            {offerExtra && (
              <button className={s.outline} onClick={onExtra}>
                Two more minutes of speed round
              </button>
            )}
            <button className={s.primary} onClick={onAgain}>
              {rest ? "Back to warm-ups" : "Warm up again"} <Arrow />
            </button>
          </div>
          <p className={s.fine} style={{ paddingTop: 16 }}>
            Your scores and transcripts are stored only on this device.{" "}
            <button className={s.text} style={{ padding: 0, minHeight: 0 }} onClick={() => void downloadNumbers()}>
              Download my numbers
            </button>
          </p>
        </div>
      </section>
    </main>
  );
}

/** Each measured answer with the round it came from. */
function zipAnswers(r: NonNullable<Snapshot["results"]>): ZipAnswer[] {
  // The same answers the score uses: measured in real time, without "mm-hm" carry-ons, number checks or anything said while paused.
  return answersFromLog(r.log, r.thresholds).map((a) => ({ sec: a.responseSec, round: a.round }));
}

