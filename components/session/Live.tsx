"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { MODES, ROUND_NAMES, type RoundId } from "@/lib/conductor/plan";
import { shownPrompt } from "@/lib/game/game-speed";
import type { Snapshot } from "@/lib/session/controller";
import { Edge, useReducedMotion } from "@/components/seam/Edge";
import s from "@/components/seam/seam.module.css";
import { clock } from "./VocalWarmup";

/** The band of light between the fields, in px on a 844px-tall screen: cold to sharp. */
export const GAP_MAX = 132;
export const GAP_MIN = 14;

/** The warm-up dial (0–1) as the height of the gap. Never shown as a number. */
export function gapFor(dial: number | null): number {
  const d = Math.max(0, Math.min(1, dial ?? 0));
  return Math.round(GAP_MAX - (GAP_MAX - GAP_MIN) * d);
}

/** A length that shrinks with short screens, so the layout keeps its proportions. */
export const scaled = (px: number) => `min(${px}px, ${((px / 844) * 100).toFixed(2)}dvh)`;

/** The dial in words: for the line under your turn, and for screen readers. */
export function dialWords(dial: number | null): string {
  if (dial === null) return "Just talk. Nothing to get right.";
  // About being warm, never about being quick: a beat to think is part of speaking well.
  if (dial < 0.34) return "Warming up.";
  if (dial < 0.67) return "Getting warmer.";
  return "Warmed up.";
}

const ROUND_LINE: Record<RoundId, string> = {
  loosen: "A friendly chat to get you talking.",
  speed: "Quick drills. Short answers.",
  game: "Questions like the real thing.",
  lockin: "Say your key points out loud.",
  check1: "Listen to the numbers, then say them backwards.",
  check2: "Listen to the numbers, then say them backwards.",
  rest: "Rest quietly. Nothing to do.",
};

const cap = (w: string) => (w ? w[0].toUpperCase() + w.slice(1) : w);
const qSize = (t: string) => (t.length > 150 ? "s" : t.length > 90 ? "m" : "l");

/**
 * The session. Your partner's field is above, yours below, and the light
 * between them is the dial: it narrows as your answers start sooner.
 * Whoever is speaking, their edge ripples toward the other.
 */
export function Live({
  snap,
  onPause,
  onResume,
  onSkip,
  onEnd,
  onWrapUp,
  onEnableSound,
  voiceTag,
}: {
  snap: Snapshot;
  onPause: () => void;
  onResume: () => void;
  onSkip: () => void;
  onEnd: () => void;
  onWrapUp: () => void;
  /** Play the partner again from a tap (the browser refused to autoplay it). */
  onEnableSound?: () => void;
  voiceTag?: string | null;
}) {
  const v = snap.view;
  const reduce = useReducedMotion();
  const index = v?.index ?? -1;
  const roundId = v?.round?.id ?? null;

  // A round's name opens the band as it starts, then the band returns to the dial.
  const [flash, setFlash] = useState<RoundId | null>(null);
  const seen = useRef(-1);
  useEffect(() => {
    if (index < 0 || index === seen.current || !roundId) return;
    seen.current = index;
    if (reduce) return;
    setFlash(roundId);
    const id = setTimeout(() => setFlash(null), 1500);
    return () => clearTimeout(id);
  }, [index, roundId, reduce]);

  // Whose turn it is when nobody is speaking: whoever didn't speak last.
  const last = useRef<"you" | "ai">("ai");
  if (snap.userSpeaking) last.current = "you";
  else if (snap.aiSpeaking) last.current = "ai";

  if (!v || !v.round) return null;
  const closing = snap.stage === "closing";
  const round = v.round.id;
  const remaining = v.sessionRemainingSec ?? 0;
  const eventWord = MODES.find((m) => m.id === snap.settings?.mode)?.event ?? "event";
  const eventLabel = v.eventInSec !== null ? `${cap(eventWord)} in ${clock(v.eventInSec)}` : `${clock(remaining)} to go`;
  const resting = round === "rest";
  // In the last round, Skip becomes Finish: the closing line now, then the scorecard.
  const lastRound = v.index === v.rounds.length - 1;
  const checking = round === "check1" || round === "check2";
  const turn = v.paused
    ? "Paused"
    : closing
      ? "That's time."
      : resting
        ? "Resting"
        : checking
          ? snap.proof?.phase === "answer"
            ? snap.userSpeaking
              ? "You're speaking"
              : "Your turn"
            : "Listening"
          : snap.userSpeaking ? "You're speaking" : snap.aiSpeaking ? "Your partner is speaking" : last.current === "ai" ? "Your turn" : "Listening";

  const gap = gapFor(snap.dial);
  const opened = flash !== null && !closing;
  const style = {
    "--gap": closing ? "0px" : opened ? "min(34dvh, 280px)" : scaled(gap),
    "--glow": closing ? 1 : !opened && gap < 30 ? ((30 - gap) / 16).toFixed(2) : 0,
  } as CSSProperties;

  const speed = round === "speed" ? snap.speed : null;
  // A spoken round with no question on screen yet: say what it's waiting for, never a question not yet heard.
  const spoken = round === "game" || round === "loosen" || round === "lockin";
  const waitingLine =
    !spoken || closing || v.paused
      ? null
      : snap.soundBlocked
        ? "Tap Enable sound to hear your partner."
        : !snap.voiceReady && !snap.voiceGone
          ? "Waiting for your partner to rejoin."
          : round === "game" && !snap.prompt
            ? "Your partner's next question is on its way."
            : null;
  const sprintLeft = speed?.kind === "sprint" ? Math.max(0, Math.ceil(speed.endsAt - performance.now() / 1000)) : 0;

  return (
    <section className={s.fixed} style={style} aria-label="Warm-up session" data-screen tabIndex={-1}>
      <div className={s.partner}>
        <div className={s.col}>
          <header className={s.bar}>
            <span className={s.mark}>Vocal Warmup</span>
            <span className={`${s.meta} ${s.num}`}>{eventLabel}</span>
          </header>
          <ol className={`${s.tracker}`} aria-label="Rounds">
            {v.rounds.map((r, i) => {
              const fill = closing || i < v.index ? 1 : i > v.index ? 0 : v.roundProgress;
              const state = i < v.index ? "done" : i === v.index ? "now" : "next";
              return (
                <li key={r.id} style={{ flexGrow: Math.max(1, r.end - r.start) }} data-state={state} aria-current={i === v.index ? "step" : undefined}>
                  <span className={s.trackBar} aria-hidden>
                    <i style={{ transform: `scaleX(${fill})` }} />
                  </span>
                  {ROUND_NAMES[r.id]}
                  {state === "done" && <span className={s.srOnly}> (done)</span>}
                </li>
              );
            })}
          </ol>
        </div>
        <div className={`${s.col} ${s.partnerMain}`}>
          {closing ? (
            <p className={s.q}>{snap.closingLine}</p>
          ) : speed?.kind === "sprint" ? (
            <>
              <p className={s.label}>Name as many as you can</p>
              <p className={s.big}>{cap(speed.category)}</p>
              <p className={s.sprintClock} aria-label={`${sprintLeft} seconds left`}>
                0:{String(sprintLeft).padStart(2, "0")}
              </p>
            </>
          ) : speed?.kind === "question" ? (
            <>
              <p className={s.label}>Quick question</p>
              <p className={s.q} data-size={qSize(speed.text)}>
                {speed.text}
              </p>
            </>
          ) : speed?.kind === "between" && speed.category ? (
            <>
              <p className={s.label}>Your category</p>
              <p className={s.big}>{cap(speed.category)}</p>
            </>
          ) : checking ? (
            <>
              <p className={s.label}>Number check</p>
              <p className={s.big}>{snap.proof?.phase === "answer" ? "Say them backwards" : snap.proof?.phase === "scoring" || snap.proof?.phase === "done" ? "Got it" : "Listen"}</p>
              <p className={`${s.body} ${s.soft}`} style={{ marginTop: 8 }}>
                {ROUND_LINE[round]}
              </p>
            </>
          ) : resting ? (
            <>
              <p className={s.label}>Rest session</p>
              <p className={s.big}>Rest quietly</p>
              <p className={`${s.body} ${s.soft} ${s.num}`} style={{ marginTop: 8 }}>
                The second check starts in {clock((1 - v.roundProgress) * (v.round.end - v.round.start))}.
              </p>
            </>
          ) : round === "game" && snap.prompt && !snap.soundBlocked && snap.voiceReady ? (
            <>
              {/* The app's wording of what the voice is asking (it puts it in its own words); captions, if on, are its actual words. */}
              <p className={s.label}>The question</p>
              <p className={s.q} data-size={qSize(shownPrompt(snap.prompt))}>
                {shownPrompt(snap.prompt)}
              </p>
            </>
          ) : (
            <>
              <p className={s.label}>{voiceTag ?? "Round"}</p>
              <p className={s.big}>{ROUND_NAMES[round]}</p>
              <p className={`${s.body} ${s.soft}`} style={{ marginTop: 8 }}>
                {waitingLine ?? ROUND_LINE[round]}
              </p>
            </>
          )}
          {snap.caption && !closing && !speed && (
            <p className={s.caption} aria-label="Captions">
              {snap.caption}
            </p>
          )}
        </div>
        <Edge side="down" level={v.paused || closing ? 0 : snap.aiSpeaking ? 0.35 + 0.65 * snap.aiLevel : 0.03} />
      </div>

      <div className={s.gapBox} aria-hidden>
        {opened && (
          <p className={s.roundName} key={flash}>
            {ROUND_NAMES[flash]}
          </p>
        )}
      </div>
      <div className={s.glow} aria-hidden />

      <div className={s.you}>
        <Edge side="up" level={v.paused || closing ? 0 : snap.userSpeaking ? 0.35 + 0.65 * snap.micLevel : 0.03} />
        <div className={`${s.col} ${s.youMain}`}>
          <p className={s.label}>You</p>
          <p className={s.turn}>{turn}</p>
          {/* What needs a tap comes first, so a short screen never hides it. */}
          {snap.soundBlocked && !closing && (
            <div className={s.offer}>
              <p className={s.body}>Your browser stopped your partner&apos;s voice from playing. Nothing counts until you can hear it.</p>
              <button className={`${s.outline} ${s.pillOn}`} onClick={onEnableSound}>
                Enable sound
              </button>
            </div>
          )}
          {snap.offerEnd && round === "game" && !closing && (
            <div className={s.offer}>
              <p className={s.body}>You sound sharp. Finish now with Lock in, or keep going.</p>
              <button className={`${s.outline} ${s.pillOn}`} onClick={onWrapUp}>
                Wrap up now
              </button>
            </div>
          )}
          {snap.notice && (
            <p className={s.notice} role="status">
              {snap.notice}
            </p>
          )}
          {round === "lockin" && lastRound && !closing && !v.paused ? (
            // Lock in has no clock to beat: say when you're done.
            <p className={s.body}>Said your points? Tap Finish when you feel ready.</p>
          ) : (
            !closing &&
            !resting &&
            !checking &&
            // The dial's words are the first thing to give way when something needs attention.
            !snap.soundBlocked &&
            !(snap.offerEnd && round === "game") &&
            !snap.notice && (
              <p className={`${s.body} ${s.soft}`}>
                <span className={s.srOnly}>Warm-up dial: </span>
                {dialWords(snap.dial)}
              </p>
            )
          )}
          {checking && <p className={`${s.body} ${s.soft}`}>There&apos;s no score here. It&apos;s your own before and after.</p>}
          {resting && <p className={`${s.body} ${s.soft}`}>Nothing to do. Sit, breathe, look out of a window.</p>}
          {speed?.kind === "sprint" && (
            <p className={s.bursts} aria-hidden>
              {Array.from({ length: Math.min(speed.bursts, 40) }, (_, i) => (
                <i key={i} />
              ))}
            </p>
          )}
          {snap.lastSprint && round === "speed" && speed?.kind !== "sprint" && (
            <p className={s.body} style={{ marginTop: 10, fontWeight: 600 }}>
              {cap(snap.lastSprint.category)}: <span className={s.num}>{snap.lastSprint.count}</span> named
            </p>
          )}
        </div>
        <div className={`${s.col} ${s.controls}`}>
          {v.paused ? (
            <button className={`${s.outline} ${s.pillOn}`} onClick={onResume} disabled={closing}>
              Resume
            </button>
          ) : (
            <button className={`${s.outline} ${s.pillOn}`} onClick={onPause} disabled={closing}>
              Pause
            </button>
          )}
          <button className={s.outline} onClick={onSkip} disabled={closing}>
            {lastRound ? "Finish" : "Skip round"}
          </button>
          {/* In the last round End and Finish would do the same thing (the closing line now): Finish alone. */}
          {!lastRound && (
            <button className={s.outline} onClick={onEnd} disabled={closing}>
              End
            </button>
          )}
        </div>
      </div>

      {/* Round changes are announced; turns are not (the user is busy talking). */}
      <p className={s.srOnly} aria-live="polite">
        {closing ? "Closing." : `${ROUND_NAMES[round]}. ${ROUND_LINE[round]}`}
      </p>
    </section>
  );
}
