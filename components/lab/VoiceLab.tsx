"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AudioEngine, type EngineFrame } from "@/lib/audio/engine";
import { preloadVad } from "@/lib/audio/silero";
import type { Measurement } from "@/lib/audio/turns";
import { EventLog, sessionClock } from "@/lib/events/log";
import { LiveAdapter } from "@/lib/voice/live-adapter";
import { RealtimeAdapter } from "@/lib/voice/realtime-adapter";
import type { VoiceAdapter, VoiceModelId } from "@/lib/voice/types";
import { Scope, type ScopeSource } from "./Scope";
import s from "./lab.module.css";

type Phase = "idle" | "starting" | "live" | "ending" | "ended" | "error";

const MODELS: { id: VoiceModelId; label: string; note: string }[] = [
  { id: "gpt-live-1.1", label: "GPT-Live 1.1", note: "default" },
  { id: "gpt-realtime-2.1", label: "Realtime 2.1", note: "fallback" },
];
const VOICES = ["marin", "gleam", "meridian", "vesper"];
const LOGGED_SERVER_EVENTS = new Set([
  "session.started",
  "session.delegation.created",
  "session.paused",
  "session.resumed",
  "session.thinking.appended",
  "info",
  "error",
  "session.closed",
]);

const median = (xs: number[]) => {
  if (!xs.length) return null;
  const a = [...xs].sort((p, q) => p - q);
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
};
const fmt = (x: number | null, digits = 2) => (x === null ? "—" : x.toFixed(digits));
const clock = (ms: number) => {
  const t = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
};

interface Info {
  sessionId: string | null;
  createMs: number;
  connectMs: number;
  latencies: { output: number; base: number; input: number } | null;
}

export function VoiceLab() {
  const [phase, setPhase] = useState<Phase>("idle");
  const [model, setModel] = useState<VoiceModelId>("gpt-live-1.1");
  const [voice, setVoice] = useState("marin");
  const [measurements, setMeasurements] = useState<Measurement[]>([]);
  const [who, setWho] = useState<{ ai: boolean; you: boolean }>({ ai: false, you: false });
  const [elapsed, setElapsed] = useState(0);
  const [usage, setUsage] = useState<number | null>(null);
  const [info, setInfo] = useState<Info | null>(null);
  const [caption, setCaption] = useState("");
  const [showCaptions, setShowCaptions] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);
  const [closeReason, setCloseReason] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const engineRef = useRef<AudioEngine | null>(null);
  const adapterRef = useRef<VoiceAdapter | null>(null);
  const micRef = useRef<MediaStream | null>(null);
  const logRef = useRef<EventLog | null>(null);
  const framesRef = useRef<EngineFrame[]>([]);
  const speechRef = useRef<{ start: number; end: number | null }[]>([]);
  const measurementsRef = useRef<Measurement[]>([]);
  const startedAtRef = useRef(0);

  useEffect(() => preloadVad(), []);

  const scopeSource = useCallback((): ScopeSource => {
    const e = engineRef.current;
    const frames = framesRef.current;
    return {
      frames,
      measurements: measurementsRef.current,
      speech: speechRef.current,
      now: frames.length ? frames[frames.length - 1].t + 0.01 : e?.ctx ? e.now() : 0,
    };
  }, []);

  // Speaking indicators and the session timer, at a calm 10 Hz.
  useEffect(() => {
    if (phase !== "live" && phase !== "ending") return;
    const id = setInterval(() => {
      const e = engineRef.current;
      if (e) setWho({ ai: e.ai.isSpeaking(), you: e.speech.isSpeaking() });
      setElapsed(performance.now() - startedAtRef.current);
    }, 100);
    return () => clearInterval(id);
  }, [phase]);

  const teardown = useCallback(async () => {
    await engineRef.current?.close();
    micRef.current?.getTracks().forEach((t) => t.stop());
    await engineRef.current?.ctx?.close().catch(() => undefined);
  }, []);

  const start = useCallback(async () => {
    setNotice(null);
    setCloseReason(null);
    setMeasurements([]);
    setUsage(null);
    setInfo(null);
    setCaption("");
    measurementsRef.current = [];
    framesRef.current = [];
    speechRef.current = [];
    startedAtRef.current = 0;
    setPhase("starting");

    // Create the audio context inside the tap so mobile browsers allow sound.
    const ctx = new AudioContext({ latencyHint: "interactive" });
    const now = sessionClock();
    const log = new EventLog(now);
    logRef.current = log;
    try {
      const mic = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
      });
      micRef.current = mic;

      const engine = new AudioEngine({
        onFrames: (fs) => {
          const buf = framesRef.current;
          buf.push(...fs);
          if (buf.length > 1200) buf.splice(0, buf.length - 1200);
        },
        onDetector: (e) => {
          log.add(e.type, undefined, e.at);
          if (e.type === "speech_start") speechRef.current.push({ start: e.at, end: null });
          if (e.type === "speech_end") {
            const last = speechRef.current[speechRef.current.length - 1];
            if (last) last.end = e.at;
            if (speechRef.current.length > 40) speechRef.current.shift();
          }
        },
        onMeasurement: (m) => {
          if (m.kind === "response") log.add("response_start", { seconds: m.seconds, aiEnd: m.aiEnd }, m.onset);
          if (m.kind === "interruption") log.add("interruption", undefined, m.onset);
          if (m.kind === "yield") log.add("voice_yield", { seconds: m.seconds, onset: m.onset }, m.aiEnd);
          if (m.kind === "first_sound") log.add("first_sound", { seconds: m.seconds, userEnd: m.userEnd }, m.aiStart);
          measurementsRef.current = [...measurementsRef.current, m];
          setMeasurements(measurementsRef.current);
        },
      });
      await engine.init(ctx);
      engine.connectMic(mic);
      engineRef.current = engine;

      const handlers = {
        onRemoteStream: (stream: MediaStream) => engine.connectAiStream(stream),
        onReady: (r: { sessionId: string | null; createMs: number; connectMs: number }) => {
          log.add("voice_connected", { model, createMs: r.createMs, connectMs: r.connectMs });
          setInfo({ ...r, latencies: engine.latencies(mic) });
          startedAtRef.current = performance.now();
          setPhase("live");
        },
        onTranscript: (whoSpoke: "ai" | "user", text: string) => {
          if (whoSpoke === "ai" && text) setCaption((c) => (c + text).slice(-160));
        },
        onUsage: (sec: number) => setUsage(sec),
        // Event names only (never content), so odd pauses can be explained later.
        onRawEvent: (e: { type: string; [k: string]: unknown }) => {
          if (LOGGED_SERVER_EVENTS.has(e.type)) {
            const err = e.error as { code?: string } | undefined;
            log.add("server_event", { type: e.type, ...(err?.code ? { code: err.code } : {}) });
          }
        },
        onWarning: (msg: string, code?: string) => {
          log.add("error", { code: code ?? null });
          setNotice(code === "autoplay" ? "Tap anywhere to let the voice play." : msg);
        },
        onClosed: (r: { reason: string; usageSeconds: number | null }) => {
          log.add("voice_closed", { reason: r.reason, usageSeconds: r.usageSeconds });
          setCloseReason(r.reason);
          if (r.usageSeconds !== null) setUsage(r.usageSeconds);
          setPhase((p) => (p === "error" ? p : "ended"));
          void teardown();
        },
      };
      const adapter: VoiceAdapter = model === "gpt-live-1.1" ? new LiveAdapter(handlers) : new RealtimeAdapter(handlers);
      adapterRef.current = adapter;
      log.add("session_start", { model, voice });
      await adapter.connect(mic, { voice });
      // The SDP exchange can succeed while media never flows (UDP and TCP 443
      // both blocked). Do not leave the user on "Connecting…" forever.
      setTimeout(() => {
        if (startedAtRef.current === 0 && adapterRef.current === adapter) {
          setNotice("The voice didn't connect. This network may block calls; try another Wi-Fi or mobile data.");
          setPhase("error");
          void adapter.close(500);
        }
      }, 15000);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setNotice(
        /Permission|NotAllowed/i.test(msg)
          ? "Microphone access was blocked. Allow the mic for this site and try again."
          : msg,
      );
      setPhase("error");
      await teardown();
    }
  }, [model, voice, teardown]);

  const end = useCallback(async () => {
    setPhase("ending");
    await adapterRef.current?.close();
  }, []);

  useEffect(() => {
    return () => {
      void adapterRef.current?.close(500);
      void teardown();
    };
  }, [teardown]);

  const responses = useMemo(() => measurements.filter((m) => m.kind === "response"), [measurements]);
  const firstSounds = useMemo(() => measurements.filter((m) => m.kind === "first_sound"), [measurements]);
  const firstWords = useMemo(() => measurements.filter((m) => m.kind === "first_words"), [measurements]);
  const medWords = median(firstWords.map((m) => (m.kind === "first_words" ? m.seconds : 0)));
  const interruptions = measurements.filter((m) => m.kind === "interruption").length;
  const yields = measurements.filter((m) => m.kind === "yield");
  const medYield = median(yields.map((m) => (m.kind === "yield" ? m.seconds : 0)));
  const last = responses[responses.length - 1];
  const medResponse = median(responses.map((m) => (m.kind === "response" ? m.seconds : 0)));
  const medFirst = median(firstSounds.map((m) => (m.kind === "first_sound" ? m.seconds : 0)));

  const copyResults = useCallback(async () => {
    // Timing numbers only — no transcripts leave the page.
    const payload = {
      app: "vocal-warmup voice proof",
      model,
      voice,
      at: new Date().toISOString(),
      userAgent: navigator.userAgent,
      connect: info,
      billedSeconds: usage,
      closeReason,
      responseStartSec: responses.map((m) => (m.kind === "response" ? +m.seconds.toFixed(3) : null)),
      timeToFirstSoundSec: firstSounds.map((m) => (m.kind === "first_sound" ? +m.seconds.toFixed(3) : null)),
      timeToFirstWordsSec: firstWords.map((m) => (m.kind === "first_words" ? +m.seconds.toFixed(3) : null)),
      interruptions,
      voiceYieldSec: yields.map((m) => (m.kind === "yield" ? +m.seconds.toFixed(3) : null)),
      medians: { responseStart: medResponse, timeToFirstSound: medFirst, timeToFirstWords: medWords, voiceYield: medYield },
      events: logRef.current?.events.filter((e) => e.type !== "ai_transcript" && e.type !== "user_transcript"),
    };
    await navigator.clipboard.writeText(JSON.stringify(payload, null, 2));
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  }, [model, voice, info, usage, closeReason, responses, firstSounds, firstWords, interruptions, yields, medResponse, medFirst, medWords, medYield]);

  const busy = phase === "starting" || phase === "ending";
  const live = phase === "live";
  const status = !live
    ? { starting: "Connecting…", ending: "Wrapping up…", ended: "Session ended", error: "Something went wrong", idle: "Ready" }[phase as Exclude<Phase, "live">]
    : who.you
      ? "You're speaking"
      : who.ai
        ? "Speaking to you"
        : "Listening";

  return (
    <main className={s.page} onClick={() => notice?.startsWith("Tap") && setNotice(null)}>
      <header className={s.header}>
        <span className={s.wordmark}>Vocal Warmup</span>
        <span className={s.pill}>Voice proof</span>
      </header>

      <section className={s.hero} aria-live="polite">
        <div className={s.heroLabel}>Response start</div>
        <div className={s.heroNumber}>
          {last && last.kind === "response" ? (
            <span className="tabular">{last.seconds.toFixed(2)}</span>
          ) : (
            <span className="tabular" style={{ color: "var(--faint)" }} aria-label="No answer measured yet">
              0.00
            </span>
          )}
          <span className={s.heroUnit}>s</span>
        </div>
        <div className={s.heroSub}>
          {responses.length ? (
            <>
              median <span className="tabular">{fmt(medResponse)}</span> s across {responses.length} {responses.length === 1 ? "answer" : "answers"}
            </>
          ) : (
            "From the moment the voice stops to the moment you start."
          )}
        </div>
      </section>

      <section className={s.scope}>
        <Scope source={scopeSource} label="Live audio levels: the AI voice on top, your voice below, with the measured gap between them." />
      </section>

      <div className={s.statusRow}>
        <span className={s.status} data-state={live ? (who.you ? "you" : who.ai ? "ai" : "listen") : phase}>
          <i aria-hidden />
          {status}
        </span>
        <span className={`tabular ${s.timer}`}>{live || phase === "ending" || phase === "ended" ? clock(elapsed) : "00:00"}</span>
      </div>

      {showCaptions && caption && (live || phase === "ending") && <p className={s.caption}>{caption.trim()}</p>}
      {notice && (
        <p className={s.notice} role="status">
          {notice}
        </p>
      )}

      <section className={s.controls}>
        <div className={s.segmented} role="radiogroup" aria-label="Voice model">
          {MODELS.map((m) => (
            <button
              key={m.id}
              role="radio"
              aria-checked={model === m.id}
              disabled={busy || live}
              className={model === m.id ? s.segOn : s.seg}
              onClick={() => setModel(m.id)}
            >
              {m.label}
              <small>{m.note}</small>
            </button>
          ))}
        </div>
        <label className={s.select}>
          <span>Voice</span>
          <select value={voice} disabled={busy || live || model !== "gpt-live-1.1"} onChange={(e) => setVoice(e.target.value)}>
            {VOICES.map((v) => (
              <option key={v} value={v}>
                {v[0].toUpperCase() + v.slice(1)}
              </option>
            ))}
          </select>
        </label>
        <label className={s.toggle}>
          <input type="checkbox" checked={showCaptions} onChange={(e) => setShowCaptions(e.target.checked)} />
          <span>Captions</span>
        </label>
      </section>

      <button className={live ? s.endButton : s.goButton} onClick={live ? end : start} disabled={busy}>
        {live ? "End conversation" : phase === "starting" ? "Connecting…" : phase === "ending" ? "Ending…" : "Start conversation"}
      </button>
      <p className={s.hint}>Headphones help: they keep the voice out of your mic, so only you are measured.</p>

      <section className={s.stats}>
        <Stat
          label="Voice's first words"
          value={fmt(medWords)}
          unit="s"
          sub={`median · first sound ${fmt(medFirst)} s`}
        />
        <Stat
          label="Interruptions"
          value={String(interruptions)}
          sub={medYield === null ? "left out of timing" : `voice stopped in ${medYield.toFixed(2)} s (median)`}
        />
        <Stat label="Connect" value={info ? (info.connectMs / 1000).toFixed(2) : "—"} unit="s" sub={info ? `session create ${(info.createMs / 1000).toFixed(2)} s` : "tap to start"} />
        <Stat label="Billed voice" value={usage === null ? "—" : String(Math.round(usage))} unit="s" sub={closeReason ? `closed: ${closeReason}` : "from session usage"} />
      </section>

      {(responses.length > 0 || firstSounds.length > 0) && (
        <section className={s.log}>
          <h2>Turns</h2>
          <ol>
            {measurements.map((m, i) =>
              m.kind === "interruption" ? null : (
                <li key={i}>
                  <span>
                    {m.kind === "response"
                      ? "You started"
                      : m.kind === "yield"
                        ? "Voice stopped after you cut in"
                        : m.kind === "first_words"
                          ? "Voice's first words"
                          : "Voice's first sound"}
                  </span>
                  <span className="tabular">{m.seconds.toFixed(2)} s</span>
                </li>
              ),
            )}
          </ol>
        </section>
      )}

      <footer className={s.footer}>
        <button className={s.linkButton} onClick={copyResults} disabled={!measurements.length && !info}>
          {copied ? "Copied" : "Copy timing results"}
        </button>
        <span>
          Nothing is stored. Audio goes to OpenAI only while a conversation runs.
          {info?.latencies && (
            <>
              {" "}Device latency reported: output {(info.latencies.output * 1000).toFixed(0)} ms, input {(info.latencies.input * 1000).toFixed(0)} ms.
            </>
          )}
        </span>
      </footer>
    </main>
  );
}

function Stat({ label, value, unit, sub }: { label: string; value: string; unit?: string; sub: string }) {
  return (
    <div className={s.stat}>
      <div className={s.statLabel}>{label}</div>
      <div className={s.statValue}>
        <span className="tabular">{value}</span>
        {unit && value !== "—" && <small>{unit}</small>}
      </div>
      <div className={s.statSub}>{sub}</div>
    </div>
  );
}
