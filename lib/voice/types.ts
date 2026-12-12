/**
 * The voice adapter: one interface over GPT-Live (default) and GPT-Realtime-2.1
 * (fallback). The conductor talks only to this interface, so the product stays
 * Vocal Warmup with a different voice model.
 *
 * Note what is NOT here: "the AI stopped talking". Neither model gives a
 * reliable local playback-end event over WebRTC (GPT-Live has none at all), so
 * the audio engine measures it from the playback stream (`onRemoteStream`).
 */

export type VoiceModelId = "gpt-live-1.1" | "gpt-realtime-2.1" | "mock" | "budget";

export interface VoiceAdapterHandlers {
  /** The AI voice's media stream. Play it, and feed it to the audio engine. */
  onRemoteStream?: (stream: MediaStream) => void;
  onReady?: (info: { sessionId: string | null; createMs: number; connectMs: number }) => void;
  /** Transcript fragments. `final` is set when the model marks a turn complete (Realtime only). */
  onTranscript?: (who: "ai" | "user", text: string, final: boolean) => void;
  /** Cumulative billed voice seconds (GPT-Live). */
  onUsage?: (seconds: number) => void;
  onClosed?: (info: { reason: string; usageSeconds: number | null }) => void;
  /** Non-fatal problems (a rejected command, moderation cut-off). */
  onWarning?: (message: string, code?: string) => void;
  /** Every raw server event, for the lab view and debugging. */
  onRawEvent?: (e: { type: string; [k: string]: unknown }) => void;
}

export interface ConnectOptions {
  voice: string;
  /** "session": silent until the first round's instructions; "lab": greets at once. */
  purpose?: "lab" | "session";
}

export interface VoiceAdapter {
  readonly model: VoiceModelId;
  connect(mic: MediaStream, opts: ConnectOptions): Promise<void>;
  /** Add behaviour instructions mid-session (e.g. at a round change). `speak` asks for a reply now. */
  instruct(text: string, opts?: { speak?: boolean }): void;
  /** Ask the voice to say a fixed line verbatim (closing line, nudges). */
  sayExactly(text: string): void;
  /** Silent context the voice can use later. */
  addContext(text: string): void;
  setInputMuted(muted: boolean): void;
  /** Silence AI playback on this device immediately (hard stop). */
  silence(): void;
  /** Duck the AI's playback on this device (barge-in, pause). Works on iOS, where volume is read-only. */
  duck(on: boolean): void;
  /** Fade AI playback out over `sec`, then silence it. */
  fadeOut(sec: number): void;
  /** Graceful close; resolves when the server confirms or after a timeout. */
  close(timeoutMs?: number): Promise<void>;
  /**
   * Try to play the voice again after the browser refused to autoplay it. Call from a tap
   * (the gesture is what lets it play). True when it plays.
   */
  resumePlayback?(): Promise<boolean>;
}
