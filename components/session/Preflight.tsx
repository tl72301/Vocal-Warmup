"use client";

import type { CSSProperties } from "react";
import type { Snapshot } from "@/lib/session/controller";
import { Edge } from "@/components/seam/Edge";
import { Check } from "@/components/seam/Icons";
import s from "@/components/seam/seam.module.css";
import { GAP_MAX, scaled } from "./Live";

const BARS = 28;

/**
 * Mic check. It also teaches the screen: your voice ripples the edge of your
 * field, and the level meter sits in the band of light between the two.
 */
export function Preflight({ snap, onReady, onCancel, onRetry, voiceTag }: { snap: Snapshot; onReady: () => void; onCancel: () => void; onRetry?: () => void; voiceTag?: string | null }) {
  const lit = Math.round(snap.micLevel * BARS);
  // The voice connects once we hear you (an extra speed round has no live voice).
  const canStart = snap.heardYou && (snap.voiceReady || !snap.voiceNeeded);
  // The partner couldn't connect: the notice says why, and the button offers another go.
  const failed = snap.voiceNeeded && !snap.voiceReady && !!snap.notice && snap.heardYou;
  const style = { "--gap": scaled(GAP_MAX) } as CSSProperties;
  return (
    <section className={s.fixed} style={style} aria-label="Mic check" data-screen tabIndex={-1}>
      <div className={s.partner}>
        <div className={s.col}>
          <header className={s.bar}>
            <span className={s.mark}>Vocal Warmup</span>
            {voiceTag && <span className={s.tag}>{voiceTag}</span>}
          </header>
        </div>
        <div className={`${s.col} ${s.partnerMain}`}>
          <p className={s.label}>Mic check</p>
          <h1 className={s.big}>Your warm-up partner</h1>
          <ul className={s.checks}>
            <li>
              <span className={s.tickBox} data-done={snap.heardYou}>
                <Check />
              </span>
              {snap.heardYou ? "We can hear you" : "Listening for your voice"}
            </li>
            {snap.voiceNeeded && (
              <li>
                <span className={s.tickBox} data-done={snap.voiceReady}>
                  <Check />
                </span>
                {snap.voiceReady ? "Your warm-up partner is ready" : snap.heardYou ? "Connecting your warm-up partner" : "Your partner joins once we hear you"}
              </li>
            )}
            <li>
              <span className={s.tickBox} data-done="true">
                <Check />
              </span>
              Headphones keep the voice out of your mic
            </li>
          </ul>
        </div>
        <Edge side="down" level={0.03} />
      </div>

      <div className={s.gapBox}>
        <div className={s.meter} role="meter" aria-label="Microphone level" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(snap.micLevel * 100)}>
          {Array.from({ length: BARS }, (_, i) => (
            <i key={i} data-on={i < lit} style={{ height: `${26 + 74 * Math.sin((Math.PI * (i + 0.5)) / BARS)}%` }} />
          ))}
        </div>
      </div>

      <div className={s.you}>
        <Edge side="up" level={Math.min(1, 0.05 + snap.micLevel * 1.1)} />
        <div className={`${s.col} ${s.youMain}`}>
          <p className={s.label}>You</p>
          <p className={s.turn} aria-live="polite">
            {snap.heardYou ? "Sounds good." : "Say “I'm ready” out loud."}
          </p>
          <p className={`${s.body} ${s.soft}`}>Your voice ripples the edge of your side. Your partner&apos;s ripples theirs.</p>
          {snap.notice && (
            <p className={s.notice} role="status">
              {snap.notice}
            </p>
          )}
        </div>
        <div className={`${s.col} ${s.controls}`} style={{ display: "grid", gridTemplateColumns: "1fr auto", gap: 12 }}>
          {failed && onRetry ? (
            <button className={s.primary} onClick={onRetry}>
              Try again
            </button>
          ) : (
            <button className={s.primary} disabled={!canStart} onClick={onReady}>
              {canStart ? "I'm ready" : "Getting ready…"}
            </button>
          )}
          <button className={s.outline} onClick={onCancel}>
            Back
          </button>
        </div>
      </div>
    </section>
  );
}
