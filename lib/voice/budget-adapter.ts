import type { ConnectOptions, VoiceAdapter, VoiceAdapterHandlers } from "./types";
import { createPlayback, fadeElement } from "./webrtc";

/**
 * Budget mode: a turn-based partner behind the same voice interface. When the
 * user stops talking, their turn is transcribed (/api/transcribe), a small
 * model writes the reply (/api/turn), and text-to-speech says it (/api/speak).
 * No live session, so no live minutes: slower to reply, at a fraction of the cost.
 *
 * The reply's audio is played into a MediaStream, exactly where a live voice's
 * audio would arrive, so response timing, barge-in and the screens work the same.
 */

/** Quiet this long after speech means the user's turn is over. */
const END_OF_TURN_SEC = 0.9;
/** Talking over the partner this long stops it (the app also ducks it at once). */
const BARGE_IN_SEC = 0.5;

function recorderMime(): string | undefined {
  const types = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];
  return types.find((t) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(t));
}

export class BudgetAdapter implements VoiceAdapter {
  readonly model = "budget" as const;
  private dest: MediaStreamAudioDestinationNode | null = null;
  private audio: HTMLAudioElement | null = null;
  private mic: MediaStream | null = null;
  private rec: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private source: AudioBufferSourceNode | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private instructions: string[] = [];
  private context: string[] = [];
  private history: { role: "user" | "assistant"; text: string }[] = [];
  private muted = false;
  private closed = false;
  private busy = false;
  /** Bumped whenever what's in flight is out of date (a new round, a mute, a barge-in). */
  private gen = 0;
  private speakingUntil = 0;
  private userWas = false;
  private stoppedAt = 0;
  private overlapSince = 0;

  constructor(
    private readonly h: VoiceAdapterHandlers,
    private readonly userSpeaking: () => boolean,
    private readonly getCtx: () => AudioContext,
  ) {}

  private now(): number {
    return performance.now() / 1000;
  }

  async connect(mic: MediaStream, _opts: ConnectOptions): Promise<void> {
    const t0 = performance.now();
    const ctx = this.getCtx();
    this.mic = mic;
    this.dest = ctx.createMediaStreamDestination();
    this.audio = createPlayback();
    this.audio.srcObject = this.dest.stream;
    void this.audio.play().catch(() => this.h.onWarning?.("Tap to allow audio playback", "autoplay"));
    this.h.onRemoteStream?.(this.dest.stream);
    this.startRec();
    this.timer = setInterval(() => this.listen(), 100);
    this.h.onReady?.({ sessionId: "budget", createMs: 0, connectMs: performance.now() - t0 });
  }

  /** "Enable sound": start playback from the user's tap, after the browser refused to autoplay it. */
  async resumePlayback(): Promise<boolean> {
    if (!this.audio) return false;
    try {
      await this.audio.play();
      return true;
    } catch {
      return false;
    }
  }

  /* ---------- Recording: one clip per user turn ---------- */

  private startRec(): void {
    if (!this.mic || this.closed || this.muted || typeof MediaRecorder === "undefined") return;
    try {
      const mime = recorderMime();
      const rec = new MediaRecorder(this.mic, mime ? { mimeType: mime, audioBitsPerSecond: 32000 } : undefined);
      this.chunks = [];
      rec.ondataavailable = (e) => e.data.size && this.chunks.push(e.data);
      rec.start();
      this.rec = rec;
    } catch {
      this.rec = null;
    }
  }

  /** Stop the current clip and return it; a new one starts right away. */
  private takeRec(): Promise<Blob | null> {
    const rec = this.rec;
    this.rec = null;
    if (!rec || rec.state === "inactive") {
      this.startRec();
      return Promise.resolve(null);
    }
    return new Promise((resolve) => {
      const chunks = this.chunks;
      rec.onstop = () => resolve(chunks.length ? new Blob(chunks, { type: rec.mimeType || "audio/webm" }) : null);
      try {
        rec.stop();
      } catch {
        resolve(null);
      }
      this.startRec();
    });
  }

  /* ---------- Turn taking ---------- */

  private listen(): void {
    if (this.closed || this.muted) return;
    const speaking = this.userSpeaking();
    const now = this.now();
    if (speaking) {
      this.userWas = true;
      this.stoppedAt = 0;
      // The user is talking over the partner: let them have the floor.
      if (now < this.speakingUntil) {
        this.overlapSince ||= now;
        if (now - this.overlapSince > BARGE_IN_SEC) this.stopSpeaking();
      }
      return;
    }
    this.overlapSince = 0;
    if (this.userWas && !this.stoppedAt) this.stoppedAt = now;
    if (this.userWas && !this.busy && now > this.speakingUntil && now - this.stoppedAt > END_OF_TURN_SEC) {
      this.userWas = false;
      void this.turn();
    }
  }

  private async turn(): Promise<void> {
    const gen = this.gen;
    this.busy = true;
    try {
      const clip = await this.takeRec();
      if (!clip || clip.size < 1500 || gen !== this.gen) return;
      const form = new FormData();
      form.set("audio", clip, "turn");
      const tr = await fetch("/api/transcribe", { method: "POST", body: form });
      const heard = (await tr.json().catch(() => ({}))) as { text?: string; error?: string };
      // A refusal (a limit, a server problem) is said out loud on screen, not swallowed.
      if (!tr.ok) return this.h.onWarning?.(tr.status === 429 && heard.error ? heard.error : "Your partner missed that. Say it again, or carry on.", "budget_turn");
      const said = heard.text?.trim() ?? "";
      if (!said || gen !== this.gen) return;
      this.h.onTranscript?.("user", said, true);
      const reply = await this.reply(said);
      if (!reply || gen !== this.gen) return;
      this.history.push({ role: "user", text: said }, { role: "assistant", text: reply });
      this.history = this.history.slice(-12);
      await this.say(reply, gen);
    } catch {
      this.h.onWarning?.("The partner missed that turn", "budget_turn");
    } finally {
      this.busy = false;
    }
  }

  private async reply(user: string | null): Promise<string> {
    const r = await fetch("/api/turn", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      // Kept inside the route's size limits (a long opening is cut, not refused).
      body: JSON.stringify({
        instructions: this.instructions.map((t) => t.slice(0, 2500)),
        context: this.context.map((t) => t.slice(0, 2000)),
        history: this.history.map((m) => ({ role: m.role, text: m.text.slice(-1500) })),
        user: user === null ? null : user.slice(-1500),
      }),
    });
    const j = (await r.json().catch(() => ({}))) as { text?: string; error?: string };
    if (!r.ok) this.h.onWarning?.(r.status === 429 && j.error ? j.error : "Your partner is having trouble replying. Give it a moment.", "budget_turn");
    return r.ok ? (j.text ?? "").trim() : "";
  }

  /** Say a line: fetch its audio, play it where a live voice would be, and wait until it ends. */
  private async say(text: string, gen: number): Promise<void> {
    const ctx = this.getCtx();
    const r = await fetch("/api/speak", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }) });
    if (!r.ok) this.h.onWarning?.("Your partner is having trouble speaking. Give it a moment.", "budget_turn");
    if (!r.ok || gen !== this.gen || this.closed || !this.dest) return;
    const buf = await ctx.decodeAudioData(await r.arrayBuffer());
    if (gen !== this.gen || this.closed || !this.dest) return;
    this.h.onTranscript?.("ai", text, true);
    await new Promise<void>((resolve) => {
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(this.dest!);
      src.onended = () => {
        if (this.source === src) this.source = null;
        resolve();
      };
      this.source?.stop();
      this.source = src;
      this.speakingUntil = this.now() + buf.duration;
      src.start();
    });
    // What was recorded while the partner spoke isn't part of the user's next turn.
    if (gen === this.gen && !this.userSpeaking()) void this.takeRec();
  }

  private stopSpeaking(): void {
    this.gen++;
    this.speakingUntil = 0;
    this.overlapSince = 0;
    try {
      this.source?.stop();
    } catch {
      /* already stopped */
    }
    this.source = null;
  }

  /* ---------- The voice interface ---------- */

  instruct(text: string, opts?: { speak?: boolean }): void {
    this.instructions = [...this.instructions, text].slice(-3);
    if (!opts?.speak || this.closed) return;
    // A new round: whatever was in flight is out of date; the partner speaks first.
    this.stopSpeaking();
    const gen = this.gen;
    void (async () => {
      try {
        const reply = await this.reply(null);
        if (!reply || gen !== this.gen) return;
        this.history = [...this.history, { role: "assistant" as const, text: reply }].slice(-12);
        await this.say(reply, gen);
      } catch {
        this.h.onWarning?.("The partner couldn't start the round", "budget_turn");
      }
    })();
  }

  sayExactly(text: string): void {
    this.stopSpeaking();
    void this.say(text, this.gen).catch(() => undefined);
  }

  addContext(text: string): void {
    this.context = [...this.context, text].slice(-6);
  }

  setInputMuted(muted: boolean): void {
    if (muted === this.muted) return;
    this.muted = muted;
    this.userWas = false;
    this.stoppedAt = 0;
    if (muted) {
      this.gen++;
      const rec = this.rec;
      this.rec = null;
      try {
        rec?.stop();
      } catch {
        /* not recording */
      }
    } else {
      this.startRec();
    }
  }

  silence(): void {
    if (this.audio) this.audio.muted = true;
  }

  duck(on: boolean): void {
    if (this.audio) this.audio.muted = on;
  }

  fadeOut(sec: number): void {
    fadeElement(this.audio, sec);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.gen++;
    if (this.timer) clearInterval(this.timer);
    try {
      this.rec?.stop();
    } catch {
      /* not recording */
    }
    try {
      this.source?.stop();
    } catch {
      /* not playing */
    }
    this.audio?.remove();
    this.dest?.disconnect();
    this.h.onClosed?.({ reason: "close_requested", usageSeconds: null });
  }
}
