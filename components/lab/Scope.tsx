"use client";

import { useEffect, useRef } from "react";
import type { EngineFrame } from "@/lib/audio/engine";
import type { Measurement } from "@/lib/audio/turns";

export interface ScopeSource {
  frames: EngineFrame[];
  measurements: Measurement[];
  speech: { start: number; end: number | null }[];
  now: number;
}

const WINDOW_SEC = 8;
const FLOOR_DB = -72;
const RANGE_DB = 60;

const level = (rms: number) => {
  const db = 20 * Math.log10(Math.max(rms, 1e-9));
  return Math.min(1, Math.max(0, (db - FLOOR_DB) / RANGE_DB));
};

/**
 * Two-lane live scope: the AI's voice on top, yours below, on one shared audio
 * clock. Each response start is drawn as a bracket from the moment the AI's
 * audio ended to the moment you started, labelled with the measured gap.
 */
export function Scope({ source, label }: { source: () => ScopeSource; label: string }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const g = canvas.getContext("2d");
    if (!g) return;
    let raf = 0;
    const css = getComputedStyle(document.documentElement);
    const accent = css.getPropertyValue("--accent").trim() || "#ffb547";
    const you = css.getPropertyValue("--you").trim() || "#f2efe8";
    const line = "rgba(242,239,232,0.08)";
    const mono = css.getPropertyValue("--font-mono").trim();

    const draw = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, h);

      const s = source();
      const t1 = s.now;
      const t0 = t1 - WINDOW_SEC;
      const x = (t: number) => ((t - t0) / WINDOW_SEC) * w;
      const laneH = h * 0.32;
      const aiMid = h * 0.3;
      const youMid = h * 0.74;

      // Second ticks.
      g.strokeStyle = line;
      g.lineWidth = 1;
      for (let t = Math.ceil(t0); t <= t1; t++) {
        g.beginPath();
        g.moveTo(Math.round(x(t)) + 0.5, 0);
        g.lineTo(Math.round(x(t)) + 0.5, h);
        g.stroke();
      }

      // Your detected speech, as a soft band behind your lane.
      g.fillStyle = "rgba(242,239,232,0.05)";
      for (const sp of s.speech) {
        const a = Math.max(t0, sp.start);
        const b = Math.min(t1, sp.end ?? t1);
        if (b > a) g.fillRect(x(a), youMid - laneH / 2, x(b) - x(a), laneH);
      }

      // Level bars, one per 10 ms frame, mirrored around each lane's centre.
      const barW = Math.max(1, w / (WINDOW_SEC * 100) - 0.5);
      for (const f of s.frames) {
        if (f.t < t0) continue;
        const px = x(f.t);
        const a = level(f.ai) * (laneH / 2);
        const m = level(f.mic) * (laneH / 2);
        if (a > 0.5) {
          g.fillStyle = accent;
          g.fillRect(px, aiMid - a, barW, a * 2);
        }
        if (m > 0.5) {
          g.fillStyle = you;
          g.globalAlpha = 0.85;
          g.fillRect(px, youMid - m, barW, m * 2);
          g.globalAlpha = 1;
        }
      }

      // Response brackets.
      g.font = `600 13px ${mono}`;
      g.textAlign = "center";
      for (const ms of s.measurements) {
        if (ms.kind !== "response" || ms.onset < t0) continue;
        const xa = x(ms.aiEnd);
        const xb = x(ms.onset);
        const y = (aiMid + youMid) / 2;
        g.strokeStyle = accent;
        g.setLineDash([3, 4]);
        g.beginPath();
        g.moveTo(xa, aiMid - laneH / 2);
        g.lineTo(xa, y);
        g.stroke();
        g.strokeStyle = you;
        g.beginPath();
        g.moveTo(xb, y);
        g.lineTo(xb, youMid + laneH / 2);
        g.stroke();
        g.setLineDash([]);
        g.strokeStyle = "rgba(242,239,232,0.6)";
        g.beginPath();
        g.moveTo(xa, y);
        g.lineTo(xb, y);
        g.stroke();
        const label = `${ms.seconds.toFixed(2)} s`;
        const tw = g.measureText(label).width + 12;
        // Keep the label clear of the lane names at the left edge.
        const cx = Math.min(w - tw / 2 - 2, Math.max(tw / 2 + 44, (xa + xb) / 2));
        g.fillStyle = "#0a0c0b";
        g.fillRect(cx - tw / 2, y - 10, tw, 20);
        g.fillStyle = you;
        g.fillText(label, cx, y + 4.5);
      }

      // Lane labels, on a backing so brackets never run through them.
      g.textAlign = "left";
      g.font = `500 11px ${mono}`;
      for (const [text, color, y] of [
        ["AI", accent, aiMid - laneH / 2 - 6],
        ["YOU", you, youMid - laneH / 2 - 6],
      ] as const) {
        g.fillStyle = "#0a0c0b";
        g.fillRect(2, y - 11, g.measureText(text).width + 8, 15);
        g.fillStyle = color;
        g.fillText(text, 6, y);
      }

      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [source]);

  return <canvas ref={ref} role="img" aria-label={label} style={{ width: "100%", height: "100%", display: "block" }} />;
}
