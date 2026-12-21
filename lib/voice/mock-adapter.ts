import type { ConnectOptions, VoiceAdapter, VoiceAdapterHandlers } from "./types";
import { createPlayback, fadeElement } from "./webrtc";

/**
 * A stand-in voice for tests and demos (`?voice=mock`). No network: it makes
 * speech-shaped audio locally (band-limited noise with a syllable rhythm) on a
 * MediaStream, exactly where a WebRTC voice's audio would arrive, so the audio
 * engine, conductor and screens all run as in a real session.
 *
 * It answers after the user stops talking, speaks when given instructions,
 * and "says" fixed lines with a duration that follows their length.
 *
 * It also behaves a little more like the real voice, which found bugs this
 * one never did: now and then it says "mm-hm"
 * while the user pauses, asks a very short follow-up, and it reports what it
 * "said" as a transcript, so the answer detection is exercised end to end.
 *
 * `&partner=messy` makes it messier still, the way the real voice has been:
 * a short tail after its turns ("Ready?"), more "mm-hm"s, and it waits a
 * little longer before taking a turn, so it jumps in at a real pause but not
 * at every breath. It ignores silent context (a move-on at the next pause),
 * so only a cut-in moves it, and it talks through anything said over it.
 * Both follow the heads-up that a round is ending: after the user's next
 * answer, a few words to wrap up and no question, then quiet until told more.
 * In Lock in, both reflect the user's answer back in a sentence ending
 * "You're ready." and then stay quiet, as Lock in's instructions ask.
 * Used with the automated speaker (tests/robot).
 */

const TURNS = [
  " Thanks. And what would you say to someone hearing this for the first time?",
  " Got it. What is the part of this you know best?",
  " Okay. How would you put that in one sentence?",
];
const SHORT_FOLLOW_UPS = [" Why that one?", " And then?", " How so?"];
export class MockAdapter implements VoiceAdapter {
  readonly model = "mock" as const;
  private ctx: AudioContext | null = null;
  private dest: MediaStreamAudioDestinationNode | null = null;
  private audio: HTMLAudioElement | null = null;
  private inputMuted = false;
  private speakingUntil = 0;
  private userWasSpeaking = false;
  private userStoppedAt = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private pending: ReturnType<typeof setTimeout>[] = [];
  private closed = false;
  private source: AudioBufferSourceNode | null = null;
  private silentUntilInstructed = false;
  /** One "mm-hm" at most per pause in the user's speech. */
  private backchanneled = false;
  private turns = 0;
  private tails = 0;
  /** Told the round is ending: wrap up after their answer, ask nothing new. */
  private wrapping = false;
  /** In Lock in: reflect their answer back, end on "You're ready.", then stay quiet. */
  private lockIn = false;
  private readonly messy = typeof window !== "undefined" && new URLSearchParams(window.location.search).get("partner") === "messy";
  /** `?heard=`: what a test says the person said first (the stand-in has no speech recognition). Reported once, as their words. */
  private heard = typeof window !== "undefined" ? (new URLSearchParams(window.location.search).get("heard") ?? "") : "";

  constructor(
    private readonly h: VoiceAdapterHandlers = {},
    private readonly userSpeaking: () => boolean = () => false,
  ) {}

  async connect(_mic: MediaStream, opts: ConnectOptions): Promise<void> {
    const t0 = performance.now();
    this.ctx = new AudioContext();
    this.dest = this.ctx.createMediaStreamDestination();
    this.audio = createPlayback();
    this.audio.srcObject = this.dest.stream;
    void this.audio.play().catch(() => undefined);
    this.h.onRemoteStream?.(this.dest.stream);
    this.silentUntilInstructed = (opts.purpose ?? "lab") === "session";
    await new Promise((r) => setTimeout(r, 400));
    this.h.onReady?.({ sessionId: "mock", createMs: 0, connectMs: performance.now() - t0 });
    if (!this.silentUntilInstructed) this.later(800, () => this.speak(2.5));
    this.timer = setInterval(() => this.listen(), 100);
  }

  private now(): number {
    return performance.now() / 1000;
  }

  private later(ms: number, fn: () => void): void {
    this.pending.push(setTimeout(() => !this.closed && fn(), ms));
  }

  /** Answer about a second after the user stops (roughly a live model's pace). */
  private listen(): void {
    const speaking = this.userSpeaking();
    if (speaking) {
      this.userWasSpeaking = true;
      this.userStoppedAt = 0;
      this.backchanneled = false;
      return;
    }
    if (this.userWasSpeaking && !this.userStoppedAt) this.userStoppedAt = this.now();
    // A short "mm-hm" while they pause, some of the time: it must not count as a turn.
    if (
      this.userWasSpeaking &&
      !this.backchanneled &&
      !this.inputMuted &&
      !this.silentUntilInstructed &&
      this.now() - this.userStoppedAt > 0.45 &&
      this.now() - this.userStoppedAt < 0.7 &&
      this.now() > this.speakingUntil
    ) {
      this.backchanneled = true;
      if (Math.random() < (this.messy ? 0.6 : 0.35)) this.speak(0.4, " Mm-hm.");
    }
    if (
      this.userWasSpeaking &&
      !this.inputMuted &&
      !this.silentUntilInstructed &&
      this.now() - this.userStoppedAt > (this.messy ? 1.5 : 1.0) &&
      this.now() > this.speakingUntil
    ) {
      this.userWasSpeaking = false;
      this.turns++;
      if (this.heard) {
        this.h.onTranscript?.("user", this.heard, true);
        this.heard = "";
      }
      if (this.wrapping) {
        this.wrapping = false;
        this.silentUntilInstructed = true;
        this.speak(1.2, " Nice, thank you.");
        return;
      }
      if (this.lockIn) {
        this.lockIn = false;
        this.silentUntilInstructed = true;
        this.speak(2.6, " That's clear, and in your own words. You're ready.");
        return;
      }
      // Mostly a full turn; now and then a very short follow-up question.
      if (Math.random() < 0.15) this.speak(0.9, SHORT_FOLLOW_UPS[this.turns % SHORT_FOLLOW_UPS.length]);
      else this.turn(1.5 + Math.random() * 2.5, TURNS[this.turns % TURNS.length]);
    }
  }

  private speak(sec: number, text?: string): void {
    if (!this.ctx || !this.dest || this.closed) return;
    if (text) this.h.onTranscript?.("ai", text, true);
    const sr = this.ctx.sampleRate;
    const n = Math.round(sec * sr);
    const buf = this.ctx.createBuffer(1, n, sr);
    const d = buf.getChannelData(0);
    // Pinkish noise, shaped into syllables (~4.5 per second) with short gaps.
    let b0 = 0;
    let b1 = 0;
    for (let i = 0; i < n; i++) {
      const w = Math.random() * 2 - 1;
      b0 = 0.97 * b0 + 0.03 * w;
      b1 = 0.6 * b1 + 0.4 * (w - b0);
      const t = i / sr;
      const syll = Math.max(0, Math.sin(2 * Math.PI * 4.5 * t)) ** 0.6;
      const edge = Math.min(1, t / 0.03, (sec - t) / 0.05);
      d[i] = 0.5 * b1 * syll * edge;
    }
    this.source?.stop();
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.connect(this.dest);
    src.start();
    this.source = src;
    this.speakingUntil = this.now() + sec;
  }

  /** A full turn; when messy, every other one ends with a short tail after a breath (as the real voice's did). */
  private turn(sec: number, text: string): void {
    this.speak(sec, text);
    if (this.messy && this.tails++ % 2 === 0) this.later((sec + 0.35) * 1000, () => this.speak(0.45, " Ready?"));
  }

  /**
   * For tests: everything this stand-in is told, in order, so a test can check what would reach
   * a voice (and what never does). It stays in the page.
   */
  private told(how: "instruct" | "say" | "context", text: string): void {
    if (typeof window === "undefined") return;
    const w = window as unknown as { __vocalWarmupTold?: { how: string; text: string }[] };
    (w.__vocalWarmupTold ??= []).push({ how, text });
  }

  instruct(text: string, opts?: { speak?: boolean }): void {
    this.told("instruct", text);
    this.silentUntilInstructed = false;
    this.wrapping = false;
    // What they said before this instruction isn't an answer to it.
    this.userWasSpeaking = false;
    this.lockIn = text.includes('end with the words "You\'re ready."');
    if (opts?.speak !== false) this.later(900, () => this.turn(2 + Math.random() * 1.5, " Here is the next one for you. What matters most about this?"));
  }

  sayExactly(text: string): void {
    this.told("say", text);
    // About 14 characters a second, like a calm speaking voice.
    this.later(1000, () => this.speak(Math.max(1.5, text.length / 14), ` ${text}`));
  }

  addContext(text?: string): void {
    if (text) this.told("context", text);
    if (text?.startsWith("This part is about to end")) this.wrapping = true;
  }

  setInputMuted(muted: boolean): void {
    this.inputMuted = muted;
  }

  silence(): void {
    if (this.audio) this.audio.muted = true;
  }

  duck(on: boolean): void {
    if (this.audio) this.audio.muted = on;
  }

  async resumePlayback(): Promise<boolean> {
    if (!this.audio) return false;
    try {
      // This voice is made in its own audio context: a device that stopped the audio stopped it too.
      if (this.ctx && this.ctx.state !== "running" && this.ctx.state !== "closed") await this.ctx.resume();
      await this.audio.play();
      return true;
    } catch {
      return false;
    }
  }

  fadeOut(sec: number): void {
    fadeElement(this.audio, sec);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.pending.forEach(clearTimeout);
    if (this.timer) clearInterval(this.timer);
    this.source?.stop();
    this.audio?.remove();
    await this.ctx?.close().catch(() => undefined);
    this.h.onClosed?.({ reason: "close_requested", usageSeconds: null });
  }
}
