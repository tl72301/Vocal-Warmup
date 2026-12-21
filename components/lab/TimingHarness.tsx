"use client";

/**
 * Timing harness for recorded test audio.
 *
 * Headless Chrome plays tests/timing/fixtures/build/mic.wav as a fake
 * microphone. That file starts with a sync burst at exactly 1.000 s, then holds
 * 20 recorded answers at known times. This page finds the burst on the audio
 * clock, then plays each question through the AI-voice path so it ends exactly
 * `gap` seconds before the answer's labelled onset. The audio engine measures
 * response start the same way it does in a real session; we compare it with
 * the known gap.
 *
 * Modes:
 * - direct: the question plays from a sample-accurate AudioBufferSource straight
 *   into the analyzer's AI input. Ground truth is exact.
 * - webrtc: the question goes through a real in-page WebRTC loopback (Opus,
 *   jitter buffer, remote MediaStream, <audio> element), the same path GPT-Live
 *   audio takes. Each question carries a 4 ms marker click 1 s before it, and
 *   the click's arrival on the analyzer gives the ground truth for that case.
 *
 * The ground truth rests on the rig: the recording and the audio clock have to
 * stay in step, and the partner's channel has to carry sound. The run checks
 * both (lib/lab/rig.ts: a second sync burst at the end of the recording, the
 * audio clock against the real one, the markers) and reports a rig that failed
 * as a setup failure, with no verdict on the cases.
 *
 * Driven by tests/timing/run-timing.mjs through window.__harness.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { Scope, type ScopeSource } from "./Scope";
import type { EngineFrame } from "@/lib/audio/engine";
import { AudioEngine } from "@/lib/audio/engine";
import type { DetectorEvent } from "@/lib/audio/detectors";
import type { Measurement } from "@/lib/audio/turns";
import { clockStats, endMarker, replayDifferences, rigReport, type ReplayDifference, type RigEvidence, type RigReport } from "@/lib/lab/rig";

interface Clip {
  file: string;
  duration: number;
  speechStart?: number;
  speechEnd: number;
  onset?: number;
}
interface Case {
  id: number;
  question: Clip & { text: string };
  answer: Clip & { text: string; onset: number };
  gap: number;
  noise: { type: string; snrDb: number | null };
  answerOnsetTime: number;
  questionEndTime: number;
}
interface Manifest {
  sampleRate: number;
  syncBurstTime: number;
  /** A second burst after the last answer (older recordings have none). */
  endBurstTime?: number;
  durationSec: number;
  cases: Case[];
}

export interface CaseResult {
  id: number;
  noise: string;
  gap: number;
  trueOnset: number;
  trueAiEnd: number;
  trueResponse: number;
  detectedOnset: number | null;
  detectedAiEnd: number | null;
  detectedResponse: number | null;
  onsetErrorMs: number | null;
  aiEndErrorMs: number | null;
  responseErrorMs: number | null;
  pass: boolean;
  note?: string;
}

export interface HarnessResult {
  mode: "direct" | "webrtc";
  sampleRate: number;
  syncAt: number;
  loopbackDelayMs: number | null;
  latencies: { output: number; base: number; input: number };
  /** Whether the rig itself held: if not, the cases prove nothing either way. */
  rig: RigReport;
  /** Cases a replay of this run's own recording measures differently: there should be none. */
  replayDiffers: ReplayDifference[];
  cases: CaseResult[];
  extraMeasurements: Measurement[];
  events: DetectorEvent[];
  /** Raw analyzer output, for offline replay of the detectors: [t, mic, ai] and [t, p]. */
  trace: { frames: number[][]; vad: number[][] };
}

export interface HarnessOptions {
  /** Send silence into the WebRTC loopback, to see what a dead partner channel reports. */
  silentLoopback?: boolean;
}

const TOLERANCE_MS = 150;
const CLICK_LEAD = 1.0; // marker click this long before the question clip starts
const MARKER_SEC = 0.004;

declare global {
  interface Window {
    __harness?: { run: (mode: "direct" | "webrtc", opts?: HarnessOptions) => Promise<HarnessResult> };
    __harnessProgress?: { phase: string; done: number; total: number };
  }
}

async function loadWav(ctx: AudioContext, path: string): Promise<AudioBuffer> {
  const r = await fetch(`/__fixtures/${path}`);
  if (!r.ok) throw new Error(`fixture ${path}: ${r.status}`);
  return ctx.decodeAudioData(await r.arrayBuffer());
}

/** Prepend a marker click (CLICK_LEAD s before the clip) for the WebRTC path. */
function withMarker(ctx: AudioContext, clip: AudioBuffer): { buffer: AudioBuffer; markerAt: number; clipAt: number } {
  const sr = ctx.sampleRate;
  const lead = Math.round(CLICK_LEAD * sr);
  const out = ctx.createBuffer(1, lead + clip.length, sr);
  const d = out.getChannelData(0);
  const m = Math.round(MARKER_SEC * sr);
  for (let i = 0; i < m; i++) d[i] = 0.9 * Math.sin((2 * Math.PI * 1000 * i) / sr + Math.PI / 2);
  d.set(clip.getChannelData(0), lead);
  return { buffer: out, markerAt: 0, clipAt: CLICK_LEAD };
}

async function loopback(ctx: AudioContext): Promise<{ input: MediaStreamAudioDestinationNode; remote: MediaStream; state: () => string; close: () => void }> {
  const input = ctx.createMediaStreamDestination();
  const a = new RTCPeerConnection();
  const b = new RTCPeerConnection();
  a.onicecandidate = (e) => e.candidate && b.addIceCandidate(e.candidate);
  b.onicecandidate = (e) => e.candidate && a.addIceCandidate(e.candidate);
  const remote = new Promise<MediaStream>((resolve) => (b.ontrack = (e) => resolve(e.streams[0] ?? new MediaStream([e.track]))));
  for (const t of input.stream.getAudioTracks()) a.addTrack(t, input.stream);
  const offer = await a.createOffer();
  await a.setLocalDescription(offer);
  await b.setRemoteDescription(offer);
  const answer = await b.createAnswer();
  await b.setLocalDescription(answer);
  await a.setRemoteDescription(answer);
  const stream = await remote;
  // Give the two ends a moment to connect; a loopback that never does carries no sound at all.
  const t0 = performance.now();
  while (b.connectionState !== "connected" && b.connectionState !== "failed" && performance.now() - t0 < 5000) await new Promise((r) => setTimeout(r, 50));
  return { input, remote: stream, state: () => b.connectionState, close: () => (a.close(), b.close()) };
}

/** Live view of a running harness (frames + measurements), for the scope. */
const live: { frames: EngineFrame[]; measurements: Measurement[]; speech: { start: number; end: number | null }[] } = {
  frames: [],
  measurements: [],
  speech: [],
};

async function run(mode: "direct" | "webrtc", opts: HarnessOptions = {}): Promise<HarnessResult> {
  const progress = (phase: string, done = 0, total = 0) => (window.__harnessProgress = { phase, done, total });
  progress("loading");
  const manifest = (await (await fetch("/__fixtures/manifest.json")).json()) as Manifest;
  const ctx = new AudioContext({ latencyHint: "interactive" });
  await ctx.resume();

  const events: DetectorEvent[] = [];
  const measurements: Measurement[] = [];
  let syncAt: number | null = null;
  let armedAt = Infinity;
  // Every loud sample on the microphone after the opening burst: the closing burst is the last of them.
  const micHits: number[] = [];
  // [real seconds, audio-clock seconds], taken together: does the audio clock keep real time?
  const clock: [number, number][] = [];
  const aiHits: number[] = [];
  let lastAiLoud = -Infinity;
  const traceFrames: number[][] = [];
  const traceVad: number[][] = [];
  const r6 = (x: number) => Math.round(x * 1e6) / 1e6;
  const engine = new AudioEngine({
    onVad: (t, p) => traceVad.push([r6(t), Math.round(p * 1e4) / 1e4]),
    onDetector: (e) => {
      events.push(e);
      if (e.type === "speech_start") live.speech.push({ start: e.at, end: null });
      if (e.type === "speech_end" && live.speech.length) live.speech[live.speech.length - 1].end = e.at;
    },
    onMeasurement: (m) => {
      measurements.push(m);
      live.measurements.push(m);
    },
    onFrames: (fs) => {
      live.frames.push(...fs);
      if (live.frames.length > 1200) live.frames.splice(0, live.frames.length - 1200);
      for (const f of fs) {
        traceFrames.push([r6(f.t), r6(f.mic), r6(f.ai), r6(f.micHi ?? 0)]);
        if (syncAt === null && f.micHit > 0 && f.t >= armedAt) syncAt = f.micHit;
        else if (syncAt !== null && f.micHit > 0) micHits.push(f.micHit);
        // A hit after 0.3 s of no loud AI samples starts a new event (markers sit in silence).
        if (f.aiHit > 0) {
          if (f.aiHit - lastAiLoud > 0.3) aiHits.push(f.aiHit);
          lastAiLoud = f.aiHit;
        }
      }
    },
  });
  await engine.init(ctx);

  const clips = await Promise.all(manifest.cases.map((c) => loadWav(ctx, c.question.file)));

  let aiInput: AudioNode;
  let loopbackDelay: number | null = null;
  let closeLoop = () => {};
  let mic: MediaStream | null = null;
  const evidence: RigEvidence = { mode, syncFound: false, endExpected: null, end: null, clock: null };
  // Every way out of the run, sound rig or not: let go of everything and say what the rig showed.
  const finish = async (cases: CaseResult[], sync: number | null): Promise<HarnessResult> => {
    evidence.clock = clockStats(clock);
    const used = new Set(cases.map((c) => c.detectedOnset));
    const result: HarnessResult = {
      mode,
      sampleRate: ctx.sampleRate,
      syncAt: sync ?? -1,
      loopbackDelayMs: loopbackDelay === null ? null : Math.round(loopbackDelay * 1000),
      latencies: mic ? engine.latencies(mic) : { output: 0, base: 0, input: 0 },
      rig: rigReport(evidence),
      replayDiffers: replayDifferences(cases, { frames: traceFrames, vad: traceVad }),
      cases,
      extraMeasurements: measurements.filter((m) => m.kind !== "response" || !used.has(m.onset)),
      events,
      trace: { frames: traceFrames, vad: traceVad },
    };
    mic?.getTracks().forEach((t) => t.stop());
    closeLoop();
    await engine.close();
    progress("done", cases.length, manifest.cases.length);
    return result;
  };
  if (mode === "webrtc") {
    const lb = await loopback(ctx);
    closeLoop = lb.close;
    evidence.loopbackState = lb.state();
    const el = document.createElement("audio");
    el.autoplay = true;
    el.srcObject = lb.remote;
    el.muted = false;
    document.body.appendChild(el);
    await el.play().catch(() => undefined);
    engine.connectAiStream(lb.remote);
    aiInput = lb.input;
    if (opts.silentLoopback) {
      const mute = ctx.createGain();
      mute.gain.value = 0;
      mute.connect(lb.input);
      aiInput = mute;
    }
    // Calibrate the loopback delay with three marker clicks.
    progress("calibrating");
    await new Promise((r) => setTimeout(r, 1500));
    const delays: number[] = [];
    for (let i = 0; i < 3; i++) {
      const before = aiHits.length;
      const src = ctx.createBufferSource();
      const { buffer } = withMarker(ctx, ctx.createBuffer(1, Math.round(ctx.sampleRate * 0.1), ctx.sampleRate));
      src.buffer = buffer;
      src.connect(aiInput);
      const when = ctx.currentTime + 0.3;
      src.start(when);
      await new Promise((r) => setTimeout(r, 900));
      if (aiHits.length > before) delays.push(aiHits[aiHits.length - 1] - when);
    }
    evidence.calibrationSent = 3;
    evidence.calibrationHeard = delays.length;
    // A loopback that carries no sound has no delay to measure: stop here instead of guessing one.
    if (lb.state() !== "connected" || delays.length < 2) return finish([], null);
    loopbackDelay = delays.sort((p, q) => p - q)[Math.floor(delays.length / 2)];
  } else {
    const g = ctx.createGain();
    engine.connectAiNode(g);
    aiInput = g;
  }

  // Open the fake microphone now: Chrome starts the file when capture starts.
  progress("syncing");
  armedAt = ctx.currentTime;
  mic = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
  });
  engine.connectMic(mic);
  const t0 = performance.now();
  while (syncAt === null) {
    // No opening burst: the microphone isn't the recording. Nothing after this could be placed in time.
    if (performance.now() - t0 > 8000) return finish([], null);
    await new Promise((r) => setTimeout(r, 20));
  }
  const sync = syncAt as number;
  evidence.syncFound = true;
  const toCtx = (fileT: number) => sync + (fileT - manifest.syncBurstTime);
  if (manifest.endBurstTime !== undefined) evidence.endExpected = toCtx(manifest.endBurstTime);

  // Schedule every question so it ends `gap` before its answer's onset.
  const truthAiEnd: number[] = [];
  const markerStarts: number[] = [];
  manifest.cases.forEach((c, i) => {
    const targetEnd = toCtx(c.questionEndTime);
    const src = ctx.createBufferSource();
    if (mode === "webrtc") {
      const { buffer, clipAt } = withMarker(ctx, clips[i]);
      src.buffer = buffer;
      const when = targetEnd - c.question.speechEnd - clipAt - (loopbackDelay ?? 0);
      markerStarts.push(when);
      src.start(Math.max(ctx.currentTime + 0.05, when));
    } else {
      src.buffer = clips[i];
      const when = targetEnd - c.question.speechEnd;
      src.start(Math.max(ctx.currentTime + 0.05, when));
      truthAiEnd.push(when + c.question.speechEnd);
    }
    src.connect(aiInput);
  });

  // Let the whole file play.
  const endAt = toCtx(manifest.durationSec) + 1.5;
  while (ctx.currentTime < endAt) {
    const done = manifest.cases.filter((c) => toCtx(c.answerOnsetTime) + 1 < ctx.currentTime).length;
    progress("running", done, manifest.cases.length);
    clock.push([performance.now() / 1000, ctx.currentTime]);
    await new Promise((r) => setTimeout(r, 250));
  }
  clock.push([performance.now() / 1000, ctx.currentTime]);
  progress("scoring");
  if (manifest.endBurstTime !== undefined) evidence.end = endMarker(micHits);
  const markersMissing: number[] = [];

  const cases: CaseResult[] = manifest.cases.map((c, i) => {
    const trueOnset = toCtx(c.answerOnsetTime);
    let trueAiEnd: number;
    let note: string | undefined;
    if (mode === "webrtc") {
      // The marker is the first loud sample after its scheduled send time: it
      // leads the question by a full second of silence and the AI channel is
      // quiet before it, so nothing else can arrive first, whatever the delay.
      const sent = markerStarts[i];
      const hit = aiHits.find((h) => h >= sent && h < sent + 3) ?? null;
      if (hit === null) {
        // No marker, no ground truth: the case can neither pass nor fail (the time below is only where it was aimed).
        note = "marker not found: no ground truth";
        markersMissing.push(c.id);
      }
      const expected = sent + (loopbackDelay ?? 0);
      trueAiEnd = (hit ?? expected) + CLICK_LEAD + c.question.speechEnd;
    } else {
      trueAiEnd = truthAiEnd[i];
    }
    const trueResponse = trueOnset - trueAiEnd;
    const m = measurements.find((x) => x.kind === "response" && Math.abs(x.onset - trueOnset) < 0.6) as
      | Extract<Measurement, { kind: "response" }>
      | undefined;
    const ms = (x: number | null, y: number) => (x === null ? null : Math.round((x - y) * 1000));
    const known = note === undefined;
    const onsetErr = ms(m?.onset ?? null, trueOnset);
    const aiEndErr = known ? ms(m?.aiEnd ?? null, trueAiEnd) : null;
    const respErr = known ? ms(m?.seconds ?? null, trueResponse) : null;
    return {
      id: c.id,
      noise: c.noise.type === "none" ? "clean" : `${c.noise.type} ${c.noise.snrDb} dB`,
      gap: c.gap,
      trueOnset,
      trueAiEnd,
      trueResponse,
      detectedOnset: m?.onset ?? null,
      detectedAiEnd: m?.aiEnd ?? null,
      detectedResponse: m?.seconds ?? null,
      onsetErrorMs: onsetErr,
      aiEndErrorMs: aiEndErr,
      responseErrorMs: respErr,
      pass: respErr !== null && Math.abs(respErr) <= TOLERANCE_MS,
      note: note ?? (m ? undefined : "no response measured"),
    };
  });

  if (markersMissing.length) evidence.markersMissing = markersMissing;
  return finish(cases, sync);
}

export function TimingHarness() {
  const [result, setResult] = useState<HarnessResult | null>(null);
  const [running, setRunning] = useState<string | null>(null);
  const [latest, setLatest] = useState<Measurement | null>(null);
  const seen = useRef(0);
  useEffect(() => {
    window.__harness = {
      run: async (mode, opts) => {
        setRunning(mode);
        const r = await run(mode, opts);
        setRunning(null);
        setResult(r);
        return r;
      },
    };
  }, []);
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => {
      const rs = live.measurements.filter((m) => m.kind === "response");
      if (rs.length !== seen.current) {
        seen.current = rs.length;
        setLatest(rs[rs.length - 1]);
      }
    }, 100);
    return () => clearInterval(id);
  }, [running]);
  const source = useCallback(
    (): ScopeSource => ({
      frames: live.frames,
      measurements: live.measurements,
      speech: live.speech,
      now: live.frames.length ? live.frames[live.frames.length - 1].t + 0.01 : 0,
    }),
    [],
  );

  if (result) return <HarnessReport result={result} />;
  return (
    <main style={{ maxWidth: 760, margin: "0 auto", padding: "28px 20px" }}>
      <div style={{ fontSize: 12, letterSpacing: "0.12em", textTransform: "uppercase", color: "var(--muted)" }}>
        Timing harness {running ? `· running (${running})` : "· ready"}
      </div>
      <div style={{ fontSize: 96, fontWeight: 500, lineHeight: 1, margin: "14px 0 6px" }}>
        <span className="tabular">{latest && latest.kind === "response" ? latest.seconds.toFixed(2) : "0.00"}</span>
        <span style={{ fontSize: 26, color: "var(--muted)", fontFamily: "var(--font-mono)" }}> s</span>
      </div>
      <p style={{ color: "var(--muted)", margin: "0 0 18px" }}>Recorded answers on a fake microphone; questions through the AI-voice path.</p>
      <div style={{ height: 220, border: "1px solid var(--line)", borderRadius: 14 }}>
        <Scope source={source} label="Live levels from the recorded test audio" />
      </div>
    </main>
  );
}

function HarnessReport({ result }: { result: HarnessResult }) {
  const errs = result.cases.map((c) => c.responseErrorMs).filter((x): x is number => x !== null);
  const abs = errs.map(Math.abs).sort((a, b) => a - b);
  const passed = result.cases.filter((c) => c.pass).length;
  const maxErr = abs.length ? abs[abs.length - 1] : null;
  const p50 = abs.length ? abs[Math.floor(abs.length / 2)] : null;
  const W = 640;
  const H = 120;
  const max = 160;
  const rig = result.rig;
  return (
    <main style={{ maxWidth: 760, margin: "0 auto", padding: "28px 20px 40px" }}>
      <div style={{ fontSize: 12, letterSpacing: "0.12em", textTransform: "uppercase", color: "var(--muted)" }}>
        Response-start timing · {result.mode === "webrtc" ? "through a WebRTC loopback" : "direct playback"}
      </div>
      {rig.ok ? (
        <h1 style={{ fontSize: 44, fontWeight: 500, margin: "8px 0 4px", lineHeight: 1.05 }}>
          <span className="tabular">{passed}</span>
          <span style={{ color: "var(--muted)" }}> / {result.cases.length}</span> within {TOLERANCE_MS} ms
        </h1>
      ) : (
        <>
          <h1 style={{ fontSize: 44, fontWeight: 500, margin: "8px 0 4px", lineHeight: 1.05 }}>Setup failure: no verdict</h1>
          <ul style={{ margin: "10px 0 16px", paddingLeft: 20, fontSize: 16, lineHeight: 1.5 }}>
            {rig.problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </>
      )}
      <p style={{ color: "var(--muted)", margin: "0 0 6px" }}>
        Rig: recording against the audio clock{" "}
        <span className="tabular" style={{ color: "var(--text)" }}>{rig.micDriftMs === null ? "not measured" : `${Math.round(rig.micDriftMs)} ms`}</span>
        {rig.clock && (
          <>
            {" "}
            · audio clock at <span className="tabular" style={{ color: "var(--text)" }}>{(rig.clock.audioPerWall * 100).toFixed(2)}%</span> of real time
          </>
        )}
      </p>
      <p style={{ color: "var(--muted)", margin: "0 0 20px" }}>
        Median error <span className="tabular" style={{ color: "var(--text)" }}>{p50} ms</span> · worst{" "}
        <span className="tabular" style={{ color: "var(--text)" }}>{maxErr} ms</span>
        {result.loopbackDelayMs !== null && <> · loopback delay {result.loopbackDelayMs} ms</>} · {result.sampleRate} Hz
        {result.cases.length > 0 && (result.replayDiffers.length === 0 ? " · a replay of the recording measures the same" : ` · a replay of the recording disagrees on case ${result.replayDiffers.map((d) => d.id).join(", ")}`)}
      </p>
      <svg viewBox={`0 0 ${W} ${H + 24}`} width="100%" role="img" aria-label="Error per test recording in milliseconds; the band shows the 150 ms tolerance.">
        <rect x={0} y={H / 2 - (TOLERANCE_MS / max) * (H / 2)} width={W} height={(TOLERANCE_MS / max) * H} fill="rgba(255,181,71,0.08)" />
        <line x1={0} x2={W} y1={H / 2} y2={H / 2} stroke="rgba(242,239,232,0.25)" />
        {result.cases.map((c, i) => {
          const x = (i + 0.5) * (W / result.cases.length);
          const e = c.responseErrorMs ?? 0;
          const y = H / 2 - (Math.max(-max, Math.min(max, e)) / max) * (H / 2);
          return (
            <g key={c.id}>
              <line x1={x} x2={x} y1={H / 2} y2={y} stroke={c.pass ? "#ffb547" : "#f2efe8"} strokeWidth={6} strokeLinecap="round" />
              <text x={x} y={H + 18} fontSize={10} textAnchor="middle" fill="#8f958f" fontFamily="var(--font-mono)">
                {c.id}
              </text>
            </g>
          );
        })}
      </svg>
      <table style={{ width: "100%", borderCollapse: "collapse", marginTop: 16, fontSize: 13 }} className="tabular">
        <thead>
          <tr style={{ color: "var(--muted)", textAlign: "right" }}>
            <th style={{ textAlign: "left", padding: "6px 4px" }}>#</th>
            <th style={{ textAlign: "left" }}>audio</th>
            <th>true</th>
            <th>measured</th>
            <th>error</th>
            <th>AI end err</th>
            <th>onset err</th>
          </tr>
        </thead>
        <tbody>
          {result.cases.map((c) => (
            <tr key={c.id} style={{ borderTop: "1px solid var(--line)", textAlign: "right" }}>
              <td style={{ textAlign: "left", padding: "6px 4px" }}>{c.id}</td>
              <td style={{ textAlign: "left", color: "var(--muted)" }}>{c.noise}</td>
              <td>{c.trueResponse.toFixed(3)}</td>
              <td>{c.detectedResponse === null ? "—" : c.detectedResponse.toFixed(3)}</td>
              <td style={{ color: c.pass ? "var(--text)" : "var(--accent)" }}>{c.responseErrorMs ?? "—"}</td>
              <td style={{ color: "var(--muted)" }}>{c.aiEndErrorMs ?? "—"}</td>
              <td style={{ color: "var(--muted)" }}>{c.onsetErrorMs ?? "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </main>
  );
}
