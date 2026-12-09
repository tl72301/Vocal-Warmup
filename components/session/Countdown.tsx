"use client";

import type { CSSProperties } from "react";
import { MODES } from "@/lib/conductor/plan";
import type { Snapshot } from "@/lib/session/controller";
import { Edge } from "@/components/seam/Edge";
import s from "@/components/seam/seam.module.css";

/** 3, 2, 1: the band opens wide for the count, then closes to the starting gap. */
export function Countdown({ snap }: { snap: Snapshot }) {
  const n = Math.max(1, Math.ceil(snap.view?.countdownSec ?? 3));
  const mode = MODES.find((m) => m.id === snap.settings?.mode);
  const style = { "--gap": "min(40dvh, 330px)" } as CSSProperties;
  return (
    <section className={s.fixed} style={style} aria-label="Starting" data-screen tabIndex={-1}>
      <div className={s.partner}>
        <div className={s.col}>
          <header className={s.bar}>
            <span className={s.mark}>Vocal Warmup</span>
          </header>
        </div>
        <div className={`${s.col} ${s.partnerMain}`}>
          <p className={s.label}>{mode ? `${mode.name} warm-up` : "Warm-up"}</p>
          <p className={s.big}>Here we go</p>
        </div>
        <Edge side="down" level={0.03} />
      </div>
      <div className={s.gapBox}>
        <p className={`${s.count} ${s.num}`} key={n} aria-live="assertive" aria-atomic>
          <span className={s.srOnly}>Starting in </span>
          {n}
        </p>
      </div>
      <div className={s.you}>
        <Edge side="up" level={0.03} />
        <div className={`${s.col} ${s.youMain}`}>
          <p className={s.label}>You</p>
          <p className={s.turn}>Take a breath.</p>
        </div>
      </div>
    </section>
  );
}
