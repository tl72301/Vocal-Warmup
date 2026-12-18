"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { preloadVad } from "@/lib/audio/silero";
import { estimateLiveSec, planSession } from "@/lib/conductor/plan";
import { SessionController } from "@/lib/session/controller";
import { markWarmedUp } from "@/lib/plan/setup-store";
import { useSettings } from "@/lib/settings";
import { liveSecToday } from "@/lib/store/db";
import type { Eagerness, VoiceModelId } from "@/lib/voice/types";
import { TopBar } from "@/components/seam/TopBar";
import s from "@/components/seam/seam.module.css";
import { Countdown } from "./Countdown";
import { Live } from "./Live";
import { Preflight } from "./Preflight";
import { Setup, type SetupChoice } from "./Setup";
import { Summary } from "./Summary";

const TAGS: Partial<Record<VoiceModelId, string>> = { mock: "Test voice", "gpt-realtime-2.1": "Realtime 2.1", budget: "Budget mode" };

/** The whole warm-up: home → mic check → 3-2-1 → rounds → closing → scorecard. */
export function VocalWarmup({ demo = false, lab = false }: { demo?: boolean; lab?: boolean }) {
  const [controller, setController] = useState(() => new SessionController());
  const snap = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const settings = useSettings();
  const override = useVoiceOverride();
  const eagerness = useEagernessOverride();
  const voiceModel: VoiceModelId = override ?? (settings.budget ? "budget" : "gpt-live");
  const voiceTag = TAGS[voiceModel] ?? null;
  const [usedLiveSec, setUsedLiveSec] = useState(0);
  // The hosted demo runs five-minute "Something else" warm-ups only, and the voice lab is off on
  // public servers unless the owner switches it on: the server says which, with the page itself.
  const [blocked, setBlocked] = useState<string | null>(null);

  // When the screen changes, move focus to it, so keyboard and screen-reader users aren't left on a button that's gone.
  const stage = snap.stage === "closing" ? "session" : snap.stage;
  const firstStage = useRef(true);
  useEffect(() => {
    if (firstStage.current) {
      firstStage.current = false;
      return;
    }
    document.querySelector<HTMLElement>("[data-screen]")?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [stage]);

  // Fetch the voice detector while the user reads the home screen.
  useEffect(() => preloadVad(), []);
  // Development runs a new component's effects twice: the first cleanup mustn't kill the controller about to be used.
  useEffect(() => {
    controller.attach();
    return () => void controller.dispose();
  }, [controller]);
  // Home skips its long introduction once someone has really started a warm-up (the mic worked and they were ready).
  useEffect(() => {
    if (snap.stage === "countdown") markWarmedUp();
  }, [snap.stage]);
  // Today's live-voice minutes, read ahead of time so Warm up stays a single tap (audio must start inside it).
  useEffect(() => {
    if (snap.stage === "setup") void liveSecToday().then(setUsedLiveSec);
  }, [snap.stage]);
  // Test voice only: lets the end-to-end runs seed a baseline on this device.
  useEffect(() => {
    if (voiceModel !== "mock") return;
    void import("@/lib/store/db").then((db) => ((window as unknown as { __vocalWarmupTest?: unknown }).__vocalWarmupTest = { saveSession: db.saveSession }));
  }, [voiceModel]);

  const start = (choice: SetupChoice) => {
    // A browser that can't run a warm-up says so, instead of failing halfway.
    const missing = unsupported();
    if (missing && voiceModel !== "mock") {
      setBlocked(`This browser can't run a warm-up (it has no ${missing}). Use a recent Chrome or Edge on a laptop.`);
      return;
    }
    // The daily cost guard (Settings) applies to the live voice only.
    if (voiceModel === "gpt-live" || voiceModel === "gpt-realtime-2.1") {
      const plan = planSession({ mode: choice.mode, lengthMin: choice.lengthMin, eventStartsAtMs: choice.eventStartsAtMs, nowMs: Date.now(), proof: settings.proof, rest: choice.rest });
      if (usedLiveSec + estimateLiveSec(plan) > settings.dailyCapMin * 60) {
        setBlocked(`This would pass the daily limit you set on this device: ${settings.dailyCapMin} live-voice minutes. You can raise it, or switch on budget mode, in Settings.`);
        return;
      }
    }
    setBlocked(null);
    void controller.begin({ ...choice, voiceModel, eagerness, voice: settings.voice, captions: settings.captions, proof: settings.proof && !choice.rest });
  };

  const again = () => {
    void controller.dispose();
    setController(new SessionController());
  };

  // "Retry microphone": a fresh attempt with the same setup, inside the tap (the browser may ask again).
  const retryMic = () => {
    const prev = controller.getSnapshot().settings;
    if (!prev) return again();
    void controller.dispose();
    const next = new SessionController();
    setController(next);
    void next.begin(prev);
  };

  // Two more minutes of speed round, straight from the scorecard (a tap, so audio may start).
  const extra = () => {
    const prev = controller.getSnapshot().settings;
    if (!prev) return;
    void controller.dispose();
    const next = new SessionController();
    setController(next);
    void next.begin({ ...prev, only: { round: "speed", sec: 120 } });
  };

  switch (snap.stage) {
    case "setup":
      return <Setup onStart={start} blocked={blocked} voiceTag={voiceTag ?? (demo ? "Demo" : null)} proof={settings.proof} demo={demo} lab={lab} />;
    case "preflight":
      return <Preflight snap={snap} onReady={() => controller.ready()} onCancel={again} onRetry={() => controller.retryVoice()} onRetryMic={retryMic} voiceTag={voiceTag} />;
    case "countdown":
      return <Countdown snap={snap} />;
    case "session":
    case "closing":
      return (
        <Live
          snap={snap}
          onPause={() => controller.pause()}
          onResume={() => controller.resume()}
          onSkip={() => controller.skip()}
          onEnd={() => controller.end()}
          onWrapUp={() => controller.wrapUp()}
          onEnableSound={() => void controller.enableSound()}
          voiceTag={voiceTag}
        />
      );
    case "summary":
      return <Summary snap={snap} onAgain={again} onExtra={extra} />;
    default:
      return (
        <main className={s.root} data-screen tabIndex={-1}>
          <section className={`${s.partner} ${s.block}`}>
            <div className={s.col}>
              <TopBar home />
              <h1 className={s.display} style={{ margin: "26px 0 12px" }}>
                Let&apos;s try that again
              </h1>
              <p className={s.body} role="alert">
                {snap.notice}
              </p>
            </div>
          </section>
          <section className={s.you} style={{ flex: 1 }}>
            <div className={s.col} style={{ paddingTop: 28, display: "grid", gridTemplateColumns: snap.micError ? "1fr auto" : "1fr", gap: 12 }}>
              {snap.micError && (
                <button className={s.primary} onClick={retryMic}>
                  Retry microphone
                </button>
              )}
              <button className={snap.micError ? s.outline : s.primary} onClick={again}>
                Back
              </button>
            </div>
          </section>
        </main>
      );
  }
}

/** What a warm-up needs that this browser lacks, in plain words, or null. */
function unsupported(): string | null {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) return "microphone access";
  if (typeof RTCPeerConnection === "undefined") return "live audio connection";
  if (typeof AudioContext === "undefined" || typeof AudioWorkletNode === "undefined") return "audio analysis";
  if (typeof MediaRecorder === "undefined") return "audio recording";
  return null;
}

/** `?voice=mock` (no network) or `?voice=realtime` (fallback model); otherwise Settings decide. */
/** `?eagerness=low|medium|high`: one reply timing for every voice connection (tests compare them). */
function useEagernessOverride(): Eagerness | undefined {
  const [value, setValue] = useState<Eagerness | undefined>(undefined);
  useEffect(() => {
    const v = new URLSearchParams(window.location.search).get("eagerness");
    if (v === "low" || v === "medium" || v === "high") setValue(v);
  }, []);
  return value;
}

function useVoiceOverride(): VoiceModelId | null {
  const [model, setModel] = useState<VoiceModelId | null>(null);
  useEffect(() => {
    const v = new URLSearchParams(window.location.search).get("voice");
    if (v === "mock") setModel("mock");
    else if (v === "realtime") setModel("gpt-realtime-2.1");
    else if (v === "budget") setModel("budget");
  }, []);
  return model;
}

/** "12:40" or "1:05:00". */
export function clock(sec: number): string {
  const t = Math.max(0, Math.ceil(sec));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const ss = String(t % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

export function timeOfDay(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}
