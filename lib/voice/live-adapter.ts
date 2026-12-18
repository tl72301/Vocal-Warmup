import type { ConnectOptions, VoiceAdapter, VoiceAdapterHandlers } from "./types";
import { addMicCopy, createPlayback, eventId, fadeElement, negotiate, send } from "./webrtc";

type ServerEvent = { type: string; [k: string]: unknown };

/**
 * GPT-Live over WebRTC. Event names and payloads follow the GPT-Live docs
 * (Managing sessions, Delegation, WebRTC): the HTTP request starts the session,
 * `session.started` arrives on the `oai-events` data channel, transcripts come
 * as `session.*_transcript.delta`, and we close with `session.close` and wait
 * for `session.closed`.
 */
export class LiveAdapter implements VoiceAdapter {
  readonly model = "gpt-live" as const;
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private audio: HTMLAudioElement | null = null;
  private closedResolve: (() => void) | null = null;
  private finished = false;
  private sessionId: string | null = null;
  /** The copies of the mic tracks this connection sends. */
  private sent: MediaStreamTrack[] = [];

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
    this.sent = addMicCopy(pc, mic);
    // A warm-up's voice connects during the mic check, before anyone should be heard: the copy it
    // sends stays switched off until the first round unmutes it, so no audio leaves the device early.
    if (opts.purpose === "session") for (const t of this.sent) t.enabled = false;

    // The event channel must exist before the offer is created.
    const dc = pc.createDataChannel("oai-events");
    this.dc = dc;
    let created: { createMs: number; model?: string; eagerness?: string } = { createMs: 0 };
    dc.addEventListener("message", (m) => this.onEvent(JSON.parse(m.data as string) as ServerEvent, t0, () => created));
    dc.addEventListener("close", () => this.finish("connection_lost", null));
    pc.addEventListener("connectionstatechange", () => {
      if (pc.connectionState === "failed") this.finish("connection_lost", null);
    });

    const n = await negotiate(pc, "/api/live", { voice: opts.voice, purpose: opts.purpose ?? "lab", ...(opts.eagerness ? { eagerness: opts.eagerness } : {}) });
    created = { createMs: n.createMs, model: n.model, eagerness: n.eagerness };
    this.sessionId = n.sessionId;
    // Do not send session.start: the HTTP request already started the session.
  }

  private onEvent(e: ServerEvent, t0: number, created: () => { createMs: number; model?: string; eagerness?: string }): void {
    this.h.onRawEvent?.(e);
    switch (e.type) {
      case "session.started": {
        // The active settings, as the session reports them (Managing sessions: "Read the active value
        // from event.session.speech_eagerness on session.started"); what the server asked for otherwise.
        const s = e.session as { id?: string; model?: unknown; speech_eagerness?: unknown } | undefined;
        const c = created();
        this.h.onReady?.({
          sessionId: s?.id ?? this.sessionId,
          createMs: c.createMs,
          connectMs: performance.now() - t0,
          model: typeof s?.model === "string" ? s.model : c.model,
          eagerness: typeof s?.speech_eagerness === "string" ? s.speech_eagerness : c.eagerness,
        });
        break;
      }
      case "session.output_transcript.delta":
        this.h.onTranscript?.("ai", String(e.delta ?? ""), false);
        break;
      case "session.input_transcript.delta":
        this.h.onTranscript?.("user", String(e.delta ?? ""), false);
        break;
      case "session.usage.updated":
        this.h.onUsage?.(Number((e.usage as { seconds?: number })?.seconds ?? 0));
        break;
      case "session.delegation.created": {
        // We run no backend in conversation rounds. Quietly tell the model so it
        // carries on instead of waiting for a result that will never come.
        const d = e.delegation as { id?: string } | undefined;
        if (d?.id) {
          send(this.dc, {
            type: "session.thinking.append",
            event_id: eventId("nobackend"),
            delegation_id: d.id,
            content: "No backend is available for this. Continue the conversation from what you already know.",
          });
        }
        break;
      }
      case "error": {
        const err = e.error as { message?: string; code?: string } | undefined;
        this.h.onWarning?.(err?.message ?? "Voice error", err?.code ?? undefined);
        break;
      }
      case "session.closed": {
        const usage = (e.usage as { seconds?: number } | undefined)?.seconds ?? null;
        this.finish(String(e.reason ?? "closed"), usage);
        break;
      }
    }
  }

  instruct(text: string, _opts?: { speak?: boolean }): void {
    // GPT-Live decides when to speak; an instruction to speak is enough.
    send(this.dc, { type: "session.instructions.append", event_id: eventId("instr"), delegation_id: null, content: text });
  }

  sayExactly(text: string): void {
    // Wording from the GPT-Live prompting guide ("Context and exact wording").
    this.instruct(`Read the following exactly, without an introduction or explanation: <say>${text}</say>`);
  }

  addContext(text: string): void {
    send(this.dc, { type: "session.thinking.append", event_id: eventId("ctx"), delegation_id: null, content: text });
  }

  setInputMuted(muted: boolean): void {
    // Muted means not sent at all: switch the outgoing copy off, as well as telling the model.
    for (const t of this.sent) t.enabled = !muted;
    send(this.dc, { type: muted ? "session.input_audio.mute" : "session.input_audio.unmute", event_id: eventId("mute") });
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

  async close(timeoutMs = 4000): Promise<void> {
    if (this.finished) return;
    const confirmed = new Promise<void>((resolve) => (this.closedResolve = resolve));
    if (!send(this.dc, { type: "session.close", event_id: eventId("close") })) {
      this.finish("closed_locally", null);
      return;
    }
    await Promise.race([confirmed, new Promise<void>((r) => setTimeout(r, timeoutMs))]);
    if (!this.finished) this.finish("close_unconfirmed", null);
  }

  private finish(reason: string, usageSeconds: number | null): void {
    if (this.finished) return;
    this.finished = true;
    this.h.onClosed?.({ reason, usageSeconds });
    this.closedResolve?.();
    this.dc?.close();
    this.pc?.getSenders().forEach((s) => s.track?.stop());
    this.pc?.close();
    if (this.audio) {
      this.audio.srcObject = null;
      this.audio.remove();
    }
  }
}
