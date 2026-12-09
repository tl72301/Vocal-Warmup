"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import s from "./seam.module.css";

/**
 * A voice as a rippling edge. Whoever is speaking, the edge of their field
 * ripples toward the other across the gap. `level` is 0–1 (how loud).
 * With reduced motion the edge only changes shape when speech starts or stops.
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

export function Edge({ side, level }: { side: "down" | "up"; level: number }) {
  const path = useRef<SVGPathElement>(null);
  const target = useRef(level);
  target.current = level;
  const reduce = useReducedMotion();
  const down = side === "down";
  const phase = down ? 0 : 1.7;

  useEffect(() => {
    if (reduce) return;
    let amp = 0;
    let raf = 0;
    const draw = (now: number) => {
      amp += (target.current * MAX_AMP - amp) * 0.14;
      path.current?.setAttribute("d", wavePath(amp, now / 1000, down, phase));
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [reduce, down, phase]);

  return (
    <svg className={s.edge} viewBox="0 0 390 28" preserveAspectRatio="none" aria-hidden>
      <path ref={path} d={wavePath(reduce && level > 0.2 ? 11 : 0, 0.9, down, phase)} />
    </svg>
  );
}
