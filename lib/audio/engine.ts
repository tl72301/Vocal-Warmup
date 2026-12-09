import { AiSpeechTracker, ENERGY_FRAME_SEC, SpeechDetector, VAD_FRAME_SEC, type DetectorEvent, type EnergyFrame } from "./detectors";
import { SileroVad } from "./silero";
import { TurnTracker, type Measurement } from "./turns";

/** Silero input is normalized toward this frame level for quiet speakers. */
const VAD_TARGET_DB = -24;
const VAD_MAX_GAIN_DB = 24;
const VAD_LEVEL_HOLD_SEC = 0.6;

export interface EngineFrame extends EnergyFrame {
  /** Latest Silero speech probability (0–1). */
  p: number;
}

export interface AudioEngineEvents {
  onDetector?: (e: DetectorEvent) => void;
  onMeasurement?: (m: Measurement) => void;
  onFrames?: (frames: EngineFrame[]) => void;
  /** Raw Silero output, for the harness and debugging. */
  onVad?: (t: number, p: number) => void;
}

/**
 * Hosts the analyzer worklet. Mic → input 0, the AI's playback stream → input 1,
 * both on one AudioContext, so speech onsets and AI audio ends share one sample
 * clock. Silero runs on the main thread on frames that already carry their
 * timestamps, so inference delay never moves a measurement.
 */
export class AudioEngine {
  readonly ai = new AiSpeechTracker();
  readonly speech = new SpeechDetector();
  readonly turns = new TurnTracker(this.ai);

  ctx!: AudioContext;
  private node!: AudioWorkletNode;
  private sink!: GainNode;
  private vad!: SileroVad;
  private vadChain: Promise<void> = Promise.resolve();
  private lastP = 0;
  private pendingVad: { t: number; p: number }[] = [];
  private energyThrough = 0;
  // Silero is level-sensitive: quiet speech (a soft speaker, a phone held low)
  // scores near zero. Real devices apply automatic gain; we also normalize the
  // copy Silero sees, never the audio we measure. Gain follows the user's
  // foreground speech level and is held between words.
  private vadGainDb = 0;
  private vadLevel: { db: number; at: number } = { db: -120, at: -Infinity };
  private micSource: MediaStreamAudioSourceNode | null = null;
  private aiSource: MediaStreamAudioSourceNode | null = null;
  private closed = false;

  constructor(private readonly handlers: AudioEngineEvents = {}) {}

  async init(ctx?: AudioContext): Promise<void> {
    this.ctx = ctx ?? new AudioContext({ latencyHint: "interactive" });
    if (this.ctx.state === "suspended") await this.ctx.resume();
    const [vad] = await Promise.all([SileroVad.create(), this.ctx.audioWorklet.addModule("/worklets/vocal-warmup-analyzer.js")]);
    this.vad = vad;
    this.node = new AudioWorkletNode(this.ctx, "vocal-warmup-analyzer", {
      numberOfInputs: 2,
      numberOfOutputs: 1,
      outputChannelCount: [1],
    });
    // Keep the graph pulled without making any sound.
    this.sink = this.ctx.createGain();
    this.sink.gain.value = 0;
    this.node.connect(this.sink).connect(this.ctx.destination);
    this.node.port.onmessage = (e) => this.onMessage(e.data);
  }

  connectMic(stream: MediaStream): void {
    this.micSource?.disconnect();
    this.micSource = this.ctx.createMediaStreamSource(stream);
    this.micSource.connect(this.node, 0, 0);
  }

  /** The AI voice as a remote WebRTC stream (the same stream the <audio> element plays). */
  connectAiStream(stream: MediaStream): void {
    this.aiSource?.disconnect();
    this.aiSource = this.ctx.createMediaStreamSource(stream);
    this.aiSource.connect(this.node, 0, 1);
  }

  /** Any node on this context as the AI voice (used by the timing harness). */
  connectAiNode(node: AudioNode): void {
    node.connect(this.node, 0, 1);
  }

  /** Audio-clock time now, seconds. */
  now(): number {
    return this.ctx.currentTime;
  }

  /** Reported device latencies, seconds (0 when the browser does not say). */
  latencies(micStream?: MediaStream): { output: number; base: number; input: number } {
    const track = micStream?.getAudioTracks()[0];
    const settings = (track?.getSettings?.() ?? {}) as MediaTrackSettings & { latency?: number };
    return {
      output: (this.ctx as AudioContext & { outputLatency?: number }).outputLatency ?? 0,
      base: this.ctx.baseLatency ?? 0,
      input: typeof settings.latency === "number" ? settings.latency : 0,
    };
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.node?.port.postMessage({ type: "stop" });
    this.micSource?.disconnect();
    this.aiSource?.disconnect();
    this.node?.disconnect();
    await this.vadChain.catch(() => undefined);
    await this.vad?.release().catch(() => undefined);
  }

  private normalizeForVad(t: number, samples: Float32Array): Float32Array {
    let sum = 0;
    for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
    const db = 10 * Math.log10(Math.max(sum / samples.length, 1e-18));
    if (db > this.speech.foregroundDb() && (db > this.vadLevel.db || t - this.vadLevel.at > VAD_LEVEL_HOLD_SEC)) {
      this.vadLevel = { db, at: t };
    }
    const target = this.vadLevel.at > -Infinity ? Math.min(VAD_MAX_GAIN_DB, Math.max(0, VAD_TARGET_DB - this.vadLevel.db)) : 0;
    // Rise at once, fall slowly (6 dB per second) so gain never pumps inside a word.
    this.vadGainDb = target >= this.vadGainDb ? target : Math.max(target, this.vadGainDb - 6 * VAD_FRAME_SEC);
    if (this.vadGainDb < 0.5) return samples;
    const g = Math.pow(10, this.vadGainDb / 20);
    const out = new Float32Array(samples.length);
    for (let i = 0; i < samples.length; i++) out[i] = Math.max(-1, Math.min(1, samples[i] * g));
    return out;
  }

  /**
   * Silero results wait here until the energy track covers their 32 ms: the
   * speech detector reads both, and energy arrives in 40 ms batches while VAD
   * frames come one by one. Judging a frame before its energy is in would
   * misread it as quiet.
   */
  private flushVad(): void {
    while (this.pendingVad.length && this.pendingVad[0].t + VAD_FRAME_SEC + ENERGY_FRAME_SEC <= this.energyThrough) {
      const { t, p } = this.pendingVad.shift()!;
      this.emit(this.speech.pushVad(t, p));
    }
  }

  private emit(events: DetectorEvent[]): void {
    for (const e of events) {
      this.handlers.onDetector?.(e);
      for (const m of this.turns.push(e)) this.handlers.onMeasurement?.(m);
    }
  }

  private onMessage(msg: { type: string; frames?: EnergyFrame[]; t?: number; samples?: Float32Array }): void {
    if (this.closed) return;
    if (msg.type === "energy" && msg.frames) {
      const out: EngineFrame[] = [];
      for (const f of msg.frames) {
        this.speech.pushEnergy(f);
        this.emit(this.ai.push(f));
        out.push({ ...f, p: this.lastP });
        this.energyThrough = f.t + ENERGY_FRAME_SEC;
      }
      this.handlers.onFrames?.(out);
      this.flushVad();
    } else if (msg.type === "vad" && msg.samples && msg.t !== undefined) {
      const { t, samples } = msg;
      this.vadChain = this.vadChain.then(async () => {
        if (this.closed) return;
        const p = await this.vad.process(this.normalizeForVad(t, samples));
        this.lastP = p;
        this.handlers.onVad?.(t, p);
        this.pendingVad.push({ t, p });
        this.flushVad();
      });
    }
  }
}
