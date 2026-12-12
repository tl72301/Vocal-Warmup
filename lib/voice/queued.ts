import type { ConnectOptions, VoiceAdapter } from "./types";

/**
 * Holds voice commands until the session is ready (GPT-Live's
 * `session.started`, Realtime's `session.created`, the mock's ready), then
 * sends them in order. The voice now connects at the countdown and reconnects
 * after the Speed round, so a round's instructions can arrive before the
 * connection does. Local playback controls (duck, fade, silence) act at once.
 */
export class QueuedVoice implements VoiceAdapter {
  private ready = false;
  private queue: (() => void)[] = [];

  constructor(readonly inner: VoiceAdapter) {}

  get model() {
    return this.inner.model;
  }

  connect(mic: MediaStream, opts: ConnectOptions): Promise<void> {
    return this.inner.connect(mic, opts);
  }

  /** Call from the adapter's onReady. */
  markReady(): void {
    this.ready = true;
    const q = this.queue;
    this.queue = [];
    for (const f of q) f();
  }

  get isReady(): boolean {
    return this.ready;
  }

  private run(f: () => void): void {
    if (this.ready) f();
    else this.queue.push(f);
  }

  instruct(text: string, opts?: { speak?: boolean }): void {
    this.run(() => this.inner.instruct(text, opts));
  }
  sayExactly(text: string): void {
    this.run(() => this.inner.sayExactly(text));
  }
  addContext(text: string): void {
    this.run(() => this.inner.addContext(text));
  }
  setInputMuted(muted: boolean): void {
    this.run(() => this.inner.setInputMuted(muted));
  }
  silence(): void {
    this.inner.silence();
  }
  duck(on: boolean): void {
    this.inner.duck(on);
  }
  fadeOut(sec: number): void {
    this.inner.fadeOut(sec);
  }
  resumePlayback(): Promise<boolean> {
    return this.inner.resumePlayback?.() ?? Promise.resolve(true);
  }
  close(timeoutMs?: number): Promise<void> {
    this.queue = [];
    return this.inner.close(timeoutMs);
  }
}
