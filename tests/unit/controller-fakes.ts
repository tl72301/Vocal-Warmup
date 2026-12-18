/**
 * Fakes for running the real SessionController under Vitest: a microphone,
 * an AudioContext, the audio engine and a voice, all counted, so a test can
 * assert that nothing survives a cancelled or finished attempt.
 *
 * Used with vi.mock in tests/unit/controller.test.ts (mocks are hoisted there).
 */

export interface Deferred<T> {
  promise: Promise<T>;
  resolve: (v: T) => void;
  reject: (e: unknown) => void;
}

export function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export class FakeTrack {
  readyState: "live" | "ended" = "live";
  enabled = true;
  kind = "audio";
  private listeners = new Map<string, Set<() => void>>();
  constructor(private readonly world: World) {
    world.tracks.push(this);
  }
  stop(): void {
    this.readyState = "ended";
  }
  clone(): FakeTrack {
    return new FakeTrack(this.world);
  }
  addEventListener(type: string, fn: () => void): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(fn);
  }
  removeEventListener(type: string, fn: () => void): void {
    this.listeners.get(type)?.delete(fn);
  }
  /** The device went away (unplugged, Bluetooth dropped). */
  unplug(): void {
    this.readyState = "ended";
    for (const fn of this.listeners.get("ended") ?? []) fn();
  }
  getSettings() {
    return {};
  }
}

export class FakeStream {
  readonly tracks: FakeTrack[];
  constructor(world: World) {
    this.tracks = [new FakeTrack(world)];
  }
  getTracks() {
    return this.tracks;
  }
  getAudioTracks() {
    return this.tracks;
  }
}

export class FakeContext {
  state: "running" | "suspended" | "interrupted" | "closed" = "running";
  destination = {};
  currentTime = 0;
  constructor(private readonly world: World) {
    world.contexts.push(this);
  }
  createGain() {
    return { connect: () => undefined, disconnect: () => undefined, gain: { value: 1 } };
  }
  async resume() {
    if (this.state !== "closed") this.state = "running";
  }
  async close() {
    this.state = "closed";
  }
  decodeAudioData() {
    // A test can hold a recorded line's decoding open, to finish it late.
    return this.world.decode ? this.world.decode.promise : Promise.reject(new Error("no audio in tests"));
  }
  createBufferSource() {
    return { connect: () => undefined, start: () => void this.world.sourcesStarted++, stop: () => undefined, buffer: null };
  }
}

export interface FakeVoiceCalls {
  instruct: string[];
  context: string[];
  exactly: string[];
  muted: boolean[];
  closed: boolean;
  /** The reply timing the connection asked for. */
  eagerness?: string;
}

/** Everything the fakes create, for the assertions. */
export class World {
  tracks: FakeTrack[] = [];
  contexts: FakeContext[] = [];
  engines: { closed: boolean; handlers: Record<string, (x: never) => void> }[] = [];
  voices: FakeVoiceCalls[] = [];
  /** What getUserMedia does next: a stream (default), an error, or a deferred the test settles. */
  nextMic: "ok" | Error | Deferred<void> = "ok";
  /** What the engine's init does next. */
  nextInit: "ok" | Error = "ok";
  /** What the next voice does: ready after `readyMs`, never ready ("silent"), or fails to connect. */
  nextVoice: { readyMs: number } | "silent" | Error = { readyMs: 50 };
  /** The voice's playback was refused by the browser's autoplay rule. */
  autoplayBlocked = false;
  userSpeaking = false;
  aiSpeaking = false;
  chimes: string[] = [];
  /** Recorded lines: the decode a test holds open, and how many buffers started playing. */
  decode: Deferred<unknown> | null = null;
  sourcesStarted = 0;
  /** Live tracks: microphones nobody let go of. */
  get liveTracks(): number {
    return this.tracks.filter((t) => t.readyState === "live").length;
  }
  get openContexts(): number {
    return this.contexts.filter((c) => c.state !== "closed").length;
  }
  get openEngines(): number {
    return this.engines.filter((e) => !e.closed).length;
  }
}
