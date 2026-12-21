"use client";

import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { Countdown } from "@/components/session/Countdown";
import { Live } from "@/components/session/Live";
import { Preflight } from "@/components/session/Preflight";
import { Summary } from "@/components/session/Summary";
import { FIXTURES } from "./fixtures";

const noop = () => undefined;

/**
 * One fixed state of one screen, the list of them, or a storyboard:
 * `?s=a,b,c&t=2200` steps through states in place, so the real transitions
 * play (the band opening for a new round, the gap closing, the fields meeting).
 */
export function Screens() {
  const params = useSearchParams();
  const keys = (params.get("s") ?? "").split(",").filter((k) => k in FIXTURES);
  const stepMs = Math.max(600, Number(params.get("t")) || 2200);
  const [i, setI] = useState(0);
  // Fixtures use the clock, so they are drawn in the browser only.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  useEffect(() => {
    if (keys.length < 2) return;
    const id = setInterval(() => setI((n) => Math.min(keys.length - 1, n + 1)), stepMs);
    return () => clearInterval(id);
  }, [keys.length, stepMs]);
  if (!mounted) return null;

  const f = keys.length ? FIXTURES[keys[Math.min(i, keys.length - 1)]] : null;
  if (!f) {
    return (
      <main style={{ padding: 24, fontSize: 18, lineHeight: 1.8 }}>
        <h1>Screens</h1>
        <ul>
          {Object.entries(FIXTURES).map(([k, v]) => (
            <li key={k}>
              <a href={`?s=${k}`}>{v.title}</a>
            </li>
          ))}
        </ul>
      </main>
    );
  }
  const snap = f.snap;
  if (snap.stage === "preflight") return <Preflight snap={snap} onReady={noop} onCancel={noop} />;
  if (snap.stage === "countdown") return <Countdown snap={snap} />;
  if (snap.stage === "summary") return <Summary key={keys[Math.min(i, keys.length - 1)]} snap={snap} onAgain={noop} onExtra={noop} reviewed={!!f.reviewed} />;
  return <Live snap={snap} onPause={noop} onResume={noop} onSkip={noop} onEnd={noop} onWrapUp={noop} />;
}
