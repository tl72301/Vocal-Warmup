"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import type { EdgeStyle } from "@/lib/look";
import { useSettings } from "@/lib/settings";
import s from "./seam.module.css";

/**
 * A voice as a moving edge. Whoever is speaking, the edge of their field
 * reaches toward the other across the gap. `level` is 0–1 (how loud).
 * How it moves is the person's choice (Settings): quick ripples, a row of
 * stitches, or one slow swell. With reduced motion the edge only changes shape
 * when speech starts or stops, whatever the style.
 */

/** The wave as an SVG path in a 390 × 28 box. `down`: it hangs below y = 0; otherwise it rises from y = 28. */
export function wavePath(amp: number, t: number, down: boolean, phase: number): string {
  let d = down ? "M0 0" : "M0 28";
  for (let x = 0; x <= 390; x += 6) {
    const a = 0.5 + 0.5 * Math.sin(x * 0.047 + t * 5.2 + phase);
    const b = 0.55 + 0.45 * Math.sin(x * 0.013 - t * 2.3 + phase * 2);
    const c = 0.8 + 0.2 * Math.sin(x * 0.11 + t * 9);
    const y = 1.5 + amp * a * b * c;
    d += ` L${x} ${(down ? y : 28 - y).toFixed(2)}`;
  }
  return d + (down ? " L390 0 Z" : " L390 28 Z");
}

const STITCH = 26; // 15 stitches across the 390 box

/** A row of stitches: rounded teeth that rise with the voice, a pulse passing along them. Same box as the wave. */
export function stitchPath(amp: number, t: number, down: boolean, phase: number): string {
  // At rest the edge is a plain line, like the other styles: stitches under a pixel high would only blur it.
  const lift = Math.max(0, amp - 1) * (20 / 19);
  let d = down ? "M0 0" : "M0 28";
  for (let x = 0; x <= 390; x += 2) {
    const k = Math.floor(x / STITCH);
    const h = 0.45 + 0.55 * (0.5 + 0.5 * Math.sin(k * 0.8 - t * 3.6 + phase));
    const y = 1.5 + lift * h * Math.pow(Math.abs(Math.sin((Math.PI * x) / STITCH)), 0.7);
    d += ` L${x} ${(down ? y : 28 - y).toFixed(2)}`;
  }
  return d + (down ? " L390 0 Z" : " L390 28 Z");
}

/** One slow swell: the whole edge lifts, and a single crest drifts along it. Same box as the wave. */
export function swellPath(amp: number, t: number, down: boolean, phase: number): string {
  let d = down ? "M0 0" : "M0 28";
  for (let x = 0; x <= 390; x += 6) {
    const crest = Math.sin((Math.PI * x) / 390 + t * 0.35 + phase) ** 2;
    const y = 1.5 + amp * 0.9 * (0.3 + 0.7 * crest);
    d += ` L${x} ${(down ? y : 28 - y).toFixed(2)}`;
  }
  return d + (down ? " L390 0 Z" : " L390 28 Z");
}

const PATHS: Record<EdgeStyle, typeof wavePath> = { ripple: wavePath, stitch: stitchPath, swell: swellPath };
/** How quickly the edge follows the voice, per frame: the swell takes its time. */
const FOLLOW: Record<EdgeStyle, number> = { ripple: 0.14, stitch: 0.14, swell: 0.05 };

export function edgePath(style: EdgeStyle, amp: number, t: number, down: boolean, phase: number): string {
  return PATHS[style](amp, t, down, phase);
}

const MAX_AMP = 20;

function subscribeMotion(fn: () => void) {
  const m = window.matchMedia("(prefers-reduced-motion: reduce)");
  m.addEventListener("change", fn);
  return () => m.removeEventListener("change", fn);
}

export function useReducedMotion(): boolean {
  return useSyncExternalStore(
    subscribeMotion,
    () => window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    () => false,
  );
}

/** `style` overrides the saved choice (the Settings preview shows each one). */
export function Edge({ side, level, style }: { side: "down" | "up"; level: number; style?: EdgeStyle }) {
  const path = useRef<SVGPathElement>(null);
  const target = useRef(level);
  target.current = level;
  const reduce = useReducedMotion();
  const saved = useSettings().edge;
  const shape = style ?? saved;
  const down = side === "down";
  const phase = down ? 0 : 1.7;

  useEffect(() => {
    if (reduce) return;
    let amp = 0;
    let raf = 0;
    const draw = (now: number) => {
      amp += (target.current * MAX_AMP - amp) * FOLLOW[shape];
      path.current?.setAttribute("d", edgePath(shape, amp, now / 1000, down, phase));
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [reduce, down, phase, shape]);

  return (
    <svg className={s.edge} viewBox="0 0 390 28" preserveAspectRatio="none" aria-hidden>
      <path ref={path} d={edgePath(shape, reduce && level > 0.2 ? 11 : 0, 0.9, down, phase)} />
    </svg>
  );
}
