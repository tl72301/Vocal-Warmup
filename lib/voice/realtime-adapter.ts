import { WARMUP_GREETING } from "./session-config";
import type { ConnectOptions, VoiceAdapter, VoiceAdapterHandlers } from "./types";
import { addMicCopy, createPlayback, eventId, fadeElement, negotiate, send } from "./webrtc";

type ServerEvent = { type: string; [k: string]: unknown };

/**
 * GPT-Realtime-2.1 over WebRTC, behind the same interface as GPT-Live. Turn
 * taking is the server VAD's; we only add a greeting and fixed lines.
 */
export class RealtimeAdapter implements VoiceAdapter {
  readonly model = "gpt-realtime-2.1" as const;
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private audio: HTMLAudioElement | null = null;
  private finished = false;
  private instructions = "";

  constructor(private readonly h: VoiceAdapterHandlers = {}) {}

  async connect(mic: MediaStream, opts: ConnectOptions): Promise<void> {
    const t0 = performance.now();
    const pc = new RTCPeerConnection();
    this.pc = pc;
    this.audio = createPlayback();
    pc.addEventListener("track", (e) => {
      const stream = e.streams[0] ?? new MediaStream([e.track]);
      if (this.audio) {
        this.audio.srcObject = stream;
        void this.audio.play().catch(() => this.h.onWarning?.("Tap to allow audio playback", "autoplay"));
      }
      this.h.onRemoteStream?.(stream);
    });
    addMicCopy(pc, mic);
    const dc = pc.createDataChannel("oai-events");
    this.dc = dc;
    let createMs = 0;
    let sessionId: string | null = null;
    dc.addEventListener("open", () => {
      // Realtime does not greet on its own: in the lab, ask for an opening turn.
      // In a session the first round's instructions do that.
      if ((opts.purpose ?? "lab") === "lab") {
        send(dc, { type: "response.create", event_id: eventId("greet"), response: { instructions: WARMUP_GREETING } });
      }
    });
    dc.addEventListener("message", (m) => {
      const e = JSON.parse(m.data as string) as ServerEvent;
      this.h.onRawEvent?.(e);
      switch (e.type) {
        case "session.created":
          this.instructions = String((e.session as { instructions?: string })?.instructions ?? "");
          this.h.onReady?.({ sessionId, createMs, connectMs: performance.now() - t0 });
          break;
        case "response.output_audio_transcript.delta":
          this.h.onTranscript?.("ai", String(e.delta ?? ""), false);
          break;
        case "response.output_audio_transcript.done":
          this.h.onTranscript?.("ai", "", true);
          break;
        case "conversation.item.input_audio_transcription.completed":
          this.h.onTranscript?.("user", String(e.transcript ?? ""), true);
          break;
        case "error": {
          const err = e.error as { message?: string; code?: string } | undefined;
          this.h.onWarning?.(err?.message ?? "Voice error", err?.code ?? undefined);
          break;
        }
      }
    });
    dc.addEventListener("close", () => this.finish("connection_lost"));
    const n = await negotiate(pc, "/api/realtime", { voice: opts.voice, purpose: opts.purpose ?? "lab" });
    createMs = n.createMs;
    sessionId = n.sessionId;
  }

  instruct(text: string, opts?: { speak?: boolean }): void {
    this.instructions = `${this.instructions}\n\n${text}`;
    send(this.dc, { type: "session.update", event_id: eventId("instr"), session: { type: "realtime", instructions: this.instructions } });
    // Realtime only speaks when asked (or after the user's turn).
    if (opts?.speak) send(this.dc, { type: "response.create", event_id: eventId("turn") });
  }

  sayExactly(text: string): void {
    send(this.dc, {
      type: "response.create",
      event_id: eventId("say"),
      response: { instructions: `Say exactly this, with nothing before or after it: "${text}"` },
    });
  }

  addContext(text: string): void {
    send(this.dc, {
      type: "conversation.item.create",
      event_id: eventId("ctx"),
      item: { type: "message", role: "system", content: [{ type: "input_text", text }] },
    });
  }

  setInputMuted(muted: boolean): void {
    this.pc?.getSenders().forEach((s) => {
      if (s.track) s.track.enabled = !muted;
    });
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
    this.finish("close_requested");
  }

  private finish(reason: string): void {
    if (this.finished) return;
    this.finished = true;
    this.h.onClosed?.({ reason, usageSeconds: null });
    this.dc?.close();
    this.pc?.getSenders().forEach((s) => s.track?.stop());
    this.pc?.close();
    if (this.audio) {
      this.audio.srcObject = null;
      this.audio.remove();
    }
  }
}
