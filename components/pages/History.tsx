"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { MODES, type Mode } from "@/lib/conductor/plan";
import { averageChange } from "@/lib/proof/digit-span";
import { answersFromLog } from "@/lib/scoring/from-log";
import { PART_NAMES, missingParts, partialParts } from "@/lib/scoring/score";
import { useSettings } from "@/lib/settings";
import { historyByMode, isCurrent, scoreHidden, updateSession, visibleNow, type ModeSummary, type StoredSession } from "@/lib/store/db";
import { Arrow, Check } from "@/components/seam/Icons";
import { TopBar } from "@/components/seam/TopBar";
import { Zip } from "@/components/seam/Zip";
import s from "@/components/seam/seam.module.css";

const REASON: Record<string, string> = { time: "On time", wall_clock: "On time", lockin_done: "On time", user_ended: "Ended early", wrapped_up: "Wrapped up early", too_late: "Too close to start" };

/**
 * History: sessions by mode with their score, personal bests, and progress
 * toward the personal baseline. Everything here is read from this device.
 */
export function History() {
  const [data, setData] = useState<ModeSummary[] | null>(null);
  // With nothing saved yet, open on the general mode: it's the one everyone can use (and the hosted demo's only one).
  const [mode, setMode] = useState<Mode>("quick");
  const { hideScore } = useSettings();
  // Bumped when a score is shown, to read History again.
  const [shown, setShown] = useState(0);
  // A score saved for later appears once its event has started: while this page stays open, and on return to the tab.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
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
  // How many scores are still waiting: when one comes due, the bests are read again with it.
  const waiting = (data ?? []).flatMap((m) => m.sessions).filter((x) => scoreHidden(x, hideScore, now)).length;

  useEffect(() => {
    // A score still saved for later (Settings) stays out of the bests too, or they'd give it away.
    void historyByMode(visibleNow(hideScore))
      .then((d) => {
        setData(d);
        // Open on the mode used most recently (only when History first opens).
        const latest = d.filter((m) => m.sessions.length).sort((a, b) => b.sessions[0].startedAt - a.sessions[0].startedAt)[0];
        if (latest && shown === 0) setMode(latest.mode);
      })
      .catch(() => setData([]));
  }, [hideScore, shown, waiting]);

  const cur = data?.find((m) => m.mode === mode) ?? null;
  const name = MODES.find((m) => m.id === mode)!.name;
  // Proof mode: every session with number checks, in any mode.
  const all = data?.flatMap((m) => m.sessions) ?? [];
  const warm = averageChange(all.filter((x) => x.kind !== "rest" && x.proof).map((x) => x.proof!));
  const rested = averageChange(all.filter((x) => x.kind === "rest" && x.proof).map((x) => x.proof!));
  const one = (n: number) => n.toFixed(1);
  const change = (n: number) => `${n > 0.049 ? "+" : n < -0.049 ? "−" : "±"}${Math.abs(n).toFixed(1)}`;

  return (
    <main className={s.root}>
      <section className={`${s.partner} ${s.block}`}>
        <div className={s.col}>
          <TopBar>
            <nav className={s.nav} aria-label="Sections">
              <Link className={s.navLink} href="/settings">
                Settings
              </Link>
            </nav>
          </TopBar>
          <h1 className={s.pageTitle}>History</h1>
          <fieldset className={s.radios} style={{ marginTop: 14 }}>
            <legend className={s.srOnly}>Mode</legend>
            <div className={s.modePills}>
              {MODES.map((x) => (
                <label key={x.id} className={`${s.radio} ${s.modePill}`}>
                  <input type="radio" name="mode" checked={mode === x.id} onChange={() => setMode(x.id)} />
                  <Check />
                  {x.name}
                </label>
              ))}
            </div>
          </fieldset>
          <div className={s.bests} aria-live="polite">
            <div>
              <b>{cur?.bests.warmup ?? "–"}</b>
              <p className={s.body}>Best Warm-up score</p>
            </div>
            <div>
              <b>{cur ? cur.sessions.filter((x) => x.kind !== "rest").length : "–"}</b>
              <p className={s.body}>Warm-ups so far</p>
            </div>
          </div>
        </div>
      </section>

      <section className={s.band}>
        <div className={`${s.col} ${s.bandPad}`}>
          <p className={s.body} style={{ fontWeight: 600 }}>
            {!cur ? "Loading your sessions…" : "The same scale every time, so your sessions can be compared with each other."}
          </p>
          <p className={s.fine} style={{ marginTop: 4 }}>
            The app calculates each score from response timing, pace, pauses and the word sprint. It&apos;s for comparing your warm-ups, not a measure of how the event itself
            went. Sessions measured before an update, or only partly measured, are marked and don&apos;t count toward your best.
          </p>
        </div>
      </section>

      <section className={`${s.you} ${s.block}`} style={{ flex: 1 }}>
        <div className={s.col}>
          <h2 className={s.label} style={{ paddingTop: 22 }}>
            {name} warm-ups
          </h2>
          {cur && cur.sessions.length === 0 && (
            <div className={s.stack} style={{ paddingTop: 12 }}>
              <p className={s.body}>No {name.toLowerCase()} warm-ups on this device yet.</p>
              <Link className={s.primary} href="/">
                Warm up <Arrow />
              </Link>
            </div>
          )}
          {cur && cur.sessions.length > 0 && (
            <ul className={s.sessions}>
              {cur.sessions.map((x) => (
                <SessionRow key={x.id} x={x} hidden={scoreHidden(x, hideScore, now)} onShow={() => void updateSession(x.id, { scoreShown: true }).then(() => setShown((n) => n + 1))} />
              ))}
            </ul>
          )}
          {(warm || rested) && (
            <div className={s.section}>
              <h2 className={s.label}>Proof mode · digits said backwards</h2>
              <table className={s.proofTable}>
                <thead>
                  <tr>
                    <th scope="col">
                      <span className={s.srOnly}>Kind of session</span>
                    </th>
                    <th scope="col">Sessions</th>
                    <th scope="col">Before</th>
                    <th scope="col">After</th>
                    <th scope="col">Change</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <th scope="row">Warm-ups</th>
                    <td>{warm?.n ?? 0}</td>
                    <td>{warm ? one(warm.before) : "–"}</td>
                    <td>{warm ? one(warm.after) : "–"}</td>
                    <td>{warm ? change(warm.change) : "–"}</td>
                  </tr>
                  <tr>
                    <th scope="row">Rest sessions</th>
                    <td>{rested?.n ?? 0}</td>
                    <td>{rested ? one(rested.before) : "–"}</td>
                    <td>{rested ? one(rested.after) : "–"}</td>
                    <td>{rested ? change(rested.change) : "–"}</td>
                  </tr>
                </tbody>
              </table>
              <p className={s.fine} style={{ marginTop: 10 }}>
                Averages of your own sessions, all modes. With only a few sessions the difference between the two rows means very little, and Vocal Warmup makes no claim that the warm-up works. A one-minute check tops out at about six digits.
              </p>
            </div>
          )}
          <p className={s.fine} style={{ paddingTop: 18 }}>
            Stored only on this device. You can download or delete it in <Link href="/settings">Settings</Link>.
          </p>
        </div>
      </section>
    </main>
  );
}

function SessionRow({ x, hidden, onShow }: { x: StoredSession; hidden: boolean; onShow: () => void }) {
  const d = new Date(x.startedAt);
  const when = d.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" }) + ", " + d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const answers = answersFromLog(x.log, x.thresholds, x.mode)
    .filter((a) => !a.opening)
    .map((a) => ({ sec: a.responseSec, round: a.round }));
  const mins = Math.max(1, Math.round(x.ranSec / 60));
  const rest = x.kind === "rest";
  const span = (n: number | null) => (n === null ? "–" : String(n));
  const event = MODES.find((m) => m.id === x.mode)?.event ?? "event";
  const missing = x.scorecard.warmup === null || !isCurrent(x) ? [] : missingParts(x.mode, x.scorecard).map((k) => PART_NAMES[k]);
  const partial = x.scorecard.warmup !== null && isCurrent(x) && partialParts(x.mode, x.scorecard).length > 0;
  return (
    <li>
      <span className={s.when}>{when}</span>
      <span className={`${s.n} ${s.num}`}>
        <b>{hidden ? "–" : (x.scorecard.warmup ?? "–")}</b>
        score
      </span>
      <span className={s.sub}>
        {hidden && (
          <>
            Score saved for after your {event} ·{" "}
            <button type="button" className={s.text} style={{ padding: 0, minHeight: 0 }} onClick={onShow}>
              Show it now
            </button>{" "}
            ·{" "}
          </>
        )}
        {!isCurrent(x) && !rest ? "Measured before an update · " : ""}
        {!hidden && missing.length > 0 ? `Partly measured: no ${missing.join(" or ")} · ` : !hidden && partial ? "Partly measured: Flow from pauses only · " : ""}
        {rest ? "Rest session · " : ""}
        {mins} min · {REASON[x.reason] ?? "Finished"}
        {x.proof && (
          <>
            {" "}
            · digits backwards {span(x.proof.before)} then {span(x.proof.after)}
          </>
        )}
      </span>
      {/* The pauses would give a saved-for-later score away: they wait with it. */}
      {answers.length > 1 && !hidden && (
        <Zip
          answers={answers}
          height={26}
          className={s.miniZip}
          table={false}
          label={`The pause before each answer: ${answers[0].sec.toFixed(1)} seconds at the start, ${answers[answers.length - 1].sec.toFixed(1)} at the end.`}
        />
      )}
    </li>
  );
}
