import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { World, FakeContext, FakeStream, deferred, type Deferred, type FakeVoiceCalls } from "./controller-fakes";

/**
 * The real SessionController with a fake microphone, audio engine and voice:
 * who owns the microphone, what a cancelled attempt leaves behind, and what
 * the log says after Pause, Skip, Resume and Wrap up.
 */

const h = vi.hoisted(() => ({
  world: null as unknown as import("./controller-fakes").World,
  sharpSec: null as number | null,
  visits: 0,
  // The saved sessions on this device: an update never creates one.
  stored: new Map<string, Record<string, unknown>>(),
  saves: 0,
  settings: {} as Record<string, unknown>,
}));

vi.mock("@/lib/audio/engine", () => ({
  AudioEngine: class {
    readonly ai = { isSpeaking: () => h.world.aiSpeaking };
    readonly speech = { isSpeaking: () => h.world.userSpeaking };
    ctx!: FakeContext;
    closed = false;
    constructor(readonly handlers: Record<string, (x: never) => void>) {
      h.world.engines.push(this);
    }
    async init(ctx: FakeContext) {
      this.ctx = ctx;
      await Promise.resolve();
      const n = h.world.nextInit;
      if (n instanceof Error) throw n;
    }
    connectMic() {}
    connectAiStream() {}
    connectAiNode() {}
    now() {
      return performance.now() / 1000;
    }
    async close() {
      this.closed = true;
    }
  },
}));

class FakeVoice {
  readonly model = "mock" as const;
  readonly calls: FakeVoiceCalls = { instruct: [], context: [], exactly: [], muted: [], closed: false };
  constructor(private readonly hs: import("@/lib/voice/types").VoiceAdapterHandlers) {
    h.world.voices.push(this.calls);
  }
  async connect(_mic: unknown, opts?: { eagerness?: string }) {
    this.calls.eagerness = opts?.eagerness;
    const n = h.world.nextVoice;
    if (n instanceof Error) throw n;
    if (h.world.autoplayBlocked) this.hs.onWarning?.("Tap to allow audio playback", "autoplay");
    if (n === "silent") return;
    // Ready before the connection's answer came back (the data channel can beat the HTTP response).
    if (n.readyMs < 0) return void this.hs.onReady?.({ sessionId: "fake", createMs: 0, connectMs: 0 });
    setTimeout(() => !this.calls.closed && this.hs.onReady?.({ sessionId: "fake", createMs: 0, connectMs: 0 }), n.readyMs);
  }
  instruct(t: string) {
    this.calls.instruct.push(t);
  }
  sayExactly(t: string) {
    this.calls.exactly.push(t);
  }
  addContext(t: string) {
    this.calls.context.push(t);
  }
  setInputMuted(m: boolean) {
    this.calls.muted.push(m);
  }
  silence() {}
  duck() {}
  fadeOut() {}
  async resumePlayback() {
    h.world.autoplayBlocked = false;
    return true;
  }
  async close() {
    this.calls.closed = true;
  }
  /** For tests: the connection is lost without our asking. */
  drop() {
    this.hs.onClosed?.({ reason: "connection_lost", usageSeconds: null });
  }
  /** For tests: the voice says something (a transcript fragment). */
  say(text: string) {
    this.hs.onTranscript?.("ai", text, false);
  }
  hear(text: string) {
    this.hs.onTranscript?.("user", text, false);
  }
  /** The browser refuses to play it (a new stream, a device change). */
  blockSound() {
    this.hs.onWarning?.("Tap to allow audio playback", "autoplay");
  }
}
const voices: FakeVoice[] = [];
const fakeVoice = (hs: import("@/lib/voice/types").VoiceAdapterHandlers) => {
  const v = new FakeVoice(hs);
  voices.push(v);
  return v;
};

vi.mock("@/lib/voice/mock-adapter", () => ({ MockAdapter: class { constructor(hs: never) { return fakeVoice(hs); } } }));
vi.mock("@/lib/voice/live-adapter", () => ({ LiveAdapter: class { constructor(hs: never) { return fakeVoice(hs); } } }));
vi.mock("@/lib/voice/realtime-adapter", () => ({ RealtimeAdapter: class { constructor(hs: never) { return fakeVoice(hs); } } }));
vi.mock("@/lib/voice/budget-adapter", () => ({ BudgetAdapter: class { constructor(hs: never) { return fakeVoice(hs); } } }));
vi.mock("@/lib/sound/chime", () => ({ chime: (k: string) => h.world.chimes.push(k), unlockChimes: () => undefined }));
vi.mock("@/lib/settings", async (orig) => {
  const m = await orig<typeof import("@/lib/settings")>();
  return { ...m, loadSettings: () => ({ ...m.DEFAULT_SETTINGS, ...h.settings }) };
});
vi.mock("@/lib/store/db", async () => {
  const { DEFAULT_THRESHOLDS } = await import("@/lib/scoring/score");
  return {
    thresholdsFor: async () => ({ thresholds: DEFAULT_THRESHOLDS, sharpSec: h.sharpSec, baselineCount: 0 }),
    sessionCount: async () => h.visits,
    saveSession: async (x: { id: string }) => {
      h.saves++;
      h.stored.set(x.id, { ...x });
    },
    updateSession: async (id: string, changes: Record<string, unknown>) => {
      const cur = h.stored.get(id);
      if (!cur) return false;
      h.stored.set(id, { ...cur, ...changes });
      return true;
    },
    bestsFor: async () => ({ warmup: null, count: 0 }),
    visibleNow: () => () => true,
    getStoredBank: async () => null,
    deletedSince: () => false,
    storeBank: async () => undefined,
  };
});
vi.mock("@/lib/drills/speed-round", () => ({
  speedApi: { transcribe: async () => "", check: async () => [], split: async () => [] },
  SpeedRound: class {
    constructor(readonly d: unknown) {}
    run(_end: number, opts: { sprints: number; switchOnly?: boolean }) {
      speedRuns.push(opts);
      return new Promise(() => undefined);
    }
    stop() {}
  },
}));
vi.mock("@/lib/proof/runner", () => ({
  ProofRunner: class {
    run() {
      return new Promise(() => undefined);
    }
    stop() {}
  },
}));
vi.mock("@/lib/audio/clips", () => ({ ClipPlayer: class { stop() {} play() { return Promise.resolve(); } playSequence() { return Promise.resolve(); } } }));

const speedRuns: { sprints: number; switchOnly?: boolean }[] = [];

import { SessionController, type SessionSettings } from "@/lib/session/controller";
import { ROUND_EAGERNESS } from "@/content/rounds";
import { answersFromLog, lockInTranscript } from "@/lib/scoring/from-log";
import { timelineOf } from "@/lib/store/export";

let w: World;
let listeners: Map<string, Set<() => void>>;
let gum: ReturnType<typeof vi.fn>;

const settings = (o: Partial<SessionSettings> = {}): SessionSettings => ({
  mode: "quick",
  lengthMin: 5,
  eventStartsAtMs: null,
  voiceModel: "mock",
  voice: "marin",
  ...o,
});

function micError(name: string, message = "") {
  const e = new Error(message);
  e.name = name;
  return e;
}

beforeEach(() => {
  w = new World();
  h.world = w;
  h.sharpSec = null;
  h.visits = 0;
  h.settings = {};
  voices.length = 0;
  speedRuns.length = 0;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance", "Date"], now: new Date("2026-12-12T10:00:00Z") });
  listeners = new Map();
  vi.stubGlobal("window", {
    location: { search: "" },
    addEventListener: (t: string, f: () => void) => {
      if (!listeners.has(t)) listeners.set(t, new Set());
      listeners.get(t)!.add(f);
    },
    removeEventListener: (t: string, f: () => void) => listeners.get(t)?.delete(f),
  });
  vi.stubGlobal("AudioContext", class extends FakeContext {
    constructor() {
      super(h.world);
    }
  });
  gum = vi.fn(async () => {
    const n = w.nextMic;
    if (n instanceof Error) throw n;
    if (n !== "ok") await (n as Deferred<void>).promise;
    return new FakeStream(w);
  });
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: gum } });
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(0) })));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const listenerCount = () => [...listeners.values()].reduce((a, s) => a + s.size, 0);
/** Let promises settle while fake time moves. */
async function advance(ms: number) {
  await vi.advanceTimersByTimeAsync(ms);
}
const engine = () => w.engines[w.engines.length - 1] as unknown as { handlers: { onDetector: (e: unknown) => void; onMeasurement: (m: unknown) => void } };
/** The user speaks: what the audio engine reports. */
function userSays(at = performance.now() / 1000) {
  engine().handlers.onDetector({ type: "speech_start", at, confirmedAt: at });
}

/** Nothing of an attempt is left: no live microphone, audio context, engine, timer or page listener. */
function expectNothingLeft() {
  expect(w.liveTracks).toBe(0);
  expect(w.openContexts).toBe(0);
  expect(w.openEngines).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
  expect(listenerCount()).toBe(0);
}

describe("microphone: one owner per attempt", () => {
  it("Back while the permission prompt is open, then the browser grants it 4 s later: the late stream is stopped and nothing starts", async () => {
    w.nextMic = deferred<void>();
    const c = new SessionController();
    void c.begin(settings());
    await advance(10);
    await c.dispose();
    (w.nextMic as Deferred<void>).resolve();
    await advance(4000);
    // The engine would hear the user and connect a voice: it never gets the chance.
    await advance(5000);
    expectNothingLeft();
    expect(w.voices).toHaveLength(0);
  });

  it("Back pressed twice, and again after the attempt failed: no errors, nothing left", async () => {
    w.nextMic = micError("NotAllowedError", "Permission denied");
    const c = new SessionController();
    await c.begin(settings());
    await c.dispose();
    await c.dispose();
    await advance(5000);
    expectNothingLeft();
  });

  it("denied in another language: the message comes from the error's name, not its text", async () => {
    w.nextMic = micError("NotAllowedError", "Autorisation refusée");
    const c = new SessionController();
    await c.begin(settings());
    const s = c.getSnapshot();
    expect(s.stage).toBe("error");
    expect(s.micError).toBe("denied");
    expect(s.notice).toMatch(/blocked/i);
    await advance(5000);
    expectNothingLeft();
  });

  it.each([
    ["NotFoundError", "absent", /no microphone/i],
    ["OverconstrainedError", "absent", /no microphone/i],
    ["NotReadableError", "busy", /in use|didn't start/i],
    ["AbortError", "busy", /in use|didn't start/i],
  ])("%s is named for what it is (%s)", async (name, kind, text) => {
    w.nextMic = micError(name);
    const c = new SessionController();
    await c.begin(settings());
    expect(c.getSnapshot().micError).toBe(kind);
    expect(c.getSnapshot().notice).toMatch(text);
  });

  it("the audio check fails to load (worklet or detector): the microphone is let go at once", async () => {
    w.nextInit = new Error("Unable to load a worklet's module.");
    const c = new SessionController();
    await c.begin(settings());
    expect(c.getSnapshot().stage).toBe("error");
    expect(c.getSnapshot().micError).toBe("engine");
    await advance(10);
    expectNothingLeft();
  });

  it("Retry microphone straight after a refusal: a fresh attempt with the same settings, and the old one stays dead", async () => {
    const first = deferred<void>();
    w.nextMic = first;
    const c = new SessionController();
    const s = settings({ material: "Notes for the budget review: three numbers, one deadline, one ask." });
    void c.begin(s);
    await c.dispose();
    w.nextMic = "ok";
    const c2 = new SessionController();
    await c2.begin(s);
    expect(c2.getSnapshot().stage).toBe("preflight");
    expect(c2.getSnapshot().settings?.material).toBe(s.material);
    first.resolve();
    await advance(100);
    // Only the new attempt holds a microphone.
    expect(w.liveTracks).toBe(1);
    await c2.dispose();
    await advance(5000);
    expectNothingLeft();
  });

  it("a page hidden for good (tab closed, navigated away) releases everything, voice included", async () => {
    const c = new SessionController();
    await c.begin(settings());
    userSays();
    await advance(200);
    expect(w.voices).toHaveLength(1);
    for (const f of [...(listeners.get("pagehide") ?? [])]) f();
    await advance(10);
    expect(w.voices[0].closed).toBe(true);
    expectNothingLeft();
  });

  it("a controller disposed before it began (React's double effect in development) still runs a session", async () => {
    const c = new SessionController();
    void c.dispose();
    c.attach();
    await c.begin(settings());
    userSays();
    await advance(200);
    c.ready();
    await advance(3500);
    expect(c.getSnapshot().stage).toBe("session");
    await c.dispose();
  });

  it("the microphone unplugged at the mic check: 'We can hear you' is withdrawn and Retry is offered", async () => {
    const c = new SessionController();
    await c.begin(settings());
    userSays();
    await advance(200);
    expect(c.getSnapshot().heardYou).toBe(true);
    w.tracks[0].unplug();
    const s = c.getSnapshot();
    expect(s.heardYou).toBe(false);
    expect(s.micError).toBe("ended");
    expect(s.notice).toMatch(/microphone stopped/i);
    await c.dispose();
  });

  it("the microphone unplugged mid-answer: that answer isn't scored", async () => {
    const c = new SessionController();
    await c.begin(settings({ mode: "quick" }));
    userSays();
    await advance(200);
    c.ready();
    await advance(3500);
    c.skip();
    c.skip();
    await advance(100);
    // Game speed: a question heard, an answer starts, then the mic ends.
    const log = () => (c as unknown as { log: { events: import("@/lib/events/log").LogEvent[] } }).log.events;
    const now = performance.now() / 1000;
    const e = engine();
    e.handlers.onDetector({ type: "ai_audio_start", at: now });
    await advance(2000);
    e.handlers.onDetector({ type: "ai_audio_end", at: now + 2, startedAt: now });
    await advance(800);
    e.handlers.onDetector({ type: "speech_start", at: now + 2.8, confirmedAt: now + 2.9 });
    e.handlers.onMeasurement({ kind: "response", onset: now + 2.8, aiEnd: now + 2, aiStart: now, seconds: 0.8 });
    await advance(1500);
    w.tracks[0].unplug();
    await advance(500);
    expect(answersFromLog(log()).length).toBe(0);
    await c.dispose();
  });
});


describe("screen wake lock", () => {
  it("granted after the warm-up was cancelled: given straight back", async () => {
    const lock = deferred<{ release: () => Promise<void> }>();
    const release = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: gum }, wakeLock: { request: () => lock.promise } });
    const c = new SessionController();
    await c.begin(settings());
    userSays();
    await advance(200);
    c.ready();
    await c.dispose();
    lock.resolve({ release });
    await advance(10);
    expect(release).toHaveBeenCalledTimes(1);
  });
});

const logOf = (c: SessionController) => (c as unknown as { log: { events: import("@/lib/events/log").LogEvent[] } }).log.events;
const notes = (c: SessionController) => logOf(c).filter((e) => e.type === "note").map((e) => e.data!);

/** A session through the mic check and the countdown, into round one. */
async function inSession(o: Partial<SessionSettings> = {}) {
  const c = new SessionController();
  await c.begin(settings(o));
  userSays();
  await advance(200);
  c.ready();
  await advance(3200);
  return c;
}

describe("how readily the voice replies in a pause", () => {
  it("each connection asks for the reply timing of the round it serves first: Loosen up at the mic check, Game speed after Speed", async () => {
    const c = await inSession();
    expect(voices[0].calls.eagerness).toBe(ROUND_EAGERNESS.loosen);
    // The five-minute general plan: Loosen up 60 s, then Speed 90 s; the voice is let go for Speed
    // and comes back 10 s before Game speed.
    await advance(145_000);
    expect(voices.length).toBe(2);
    expect(voices[1].calls.eagerness).toBe(ROUND_EAGERNESS.game);
    const connected = logOf(c).filter((e) => e.type === "voice_connected");
    expect(connected).toHaveLength(2);
    await c.dispose();
  });

  it("a test override asks for the same reply timing on every connection", async () => {
    const c = await inSession({ eagerness: "high" });
    await advance(145_000);
    expect(voices.map((v) => v.calls.eagerness)).toEqual(["high", "high"]);
    await c.dispose();
  });

  it("the log records the model and reply timing the session started with, as labels", async () => {
    const c = await inSession();
    const e = logOf(c).find((x) => x.type === "voice_connected")!;
    expect(Object.keys(e.data!)).toEqual(expect.arrayContaining(["model", "live", "eagerness"]));
    await c.dispose();
  });
});

describe("voice readiness: one deadline from connecting to ready", () => {
  it("the connection is made but the voice never says it's ready: after 15 s it's let go, with a message and Try again", async () => {
    w.nextVoice = "silent";
    const c = new SessionController();
    await c.begin(settings());
    userSays();
    await advance(16_000);
    const s = c.getSnapshot();
    expect(s.voiceReady).toBe(false);
    expect(s.notice).toMatch(/couldn't connect/i);
    expect(s.voiceError).toBe("retry");
    expect(w.voices[0].closed).toBe(true);
    await c.dispose();
  });

  it("ready before the connection call returns: ready, and no timeout message later", async () => {
    w.nextVoice = { readyMs: -1 };
    const c = new SessionController();
    await c.begin(settings());
    userSays();
    await advance(20_000);
    expect(c.getSnapshot().voiceReady).toBe(true);
    expect(c.getSnapshot().notice).toBeNull();
    await c.dispose();
  });

  it("a limit from the server is explained, with no Try again (it would only fail the same way)", async () => {
    w.nextVoice = new Error("Today's demo limit is reached. Try again tomorrow.");
    const c = new SessionController();
    await c.begin(settings());
    userSays();
    await advance(100);
    expect(c.getSnapshot().notice).toMatch(/limit/);
    expect(c.getSnapshot().voiceError).toBe("limit");
    await c.dispose();
  });

  it("a voice that was let go can't change captions, notices or readiness", async () => {
    w.nextVoice = "silent";
    const c = new SessionController();
    await c.begin(settings({ captions: true }));
    userSays();
    await advance(16_000);
    w.nextVoice = { readyMs: 50 };
    c.retryVoice();
    await advance(200);
    const old = voices[0];
    old.say(" Something from the old connection.");
    old.hear(" words heard by the old connection");
    expect(c.getSnapshot().caption).toBeNull();
    expect(logOf(c).filter((e) => e.type === "user_transcript")).toHaveLength(0);
    await c.dispose();
  });

  it("a mic check left idle lets the voice go; I'm ready still works and brings it back", async () => {
    const c = new SessionController();
    await c.begin(settings());
    userSays();
    await advance(500);
    expect(c.getSnapshot().voiceReady).toBe(true);
    await advance(95_000);
    expect(w.voices[0].closed).toBe(true);
    expect(c.getSnapshot().voiceIdle).toBe(true);
    c.ready();
    expect(c.getSnapshot().stage).toBe("countdown");
    await advance(3500);
    expect(w.voices).toHaveLength(2);
    expect(c.getSnapshot().stage).toBe("session");
    // Round one's opening reached the new voice.
    expect(w.voices[1].instruct.length).toBeGreaterThan(0);
    await c.dispose();
  });
});

describe("sound the browser wouldn't play", () => {
  it("autoplay refused: Enable sound, and it plays again from the tap", async () => {
    w.autoplayBlocked = true;
    const c = new SessionController();
    await c.begin(settings());
    userSays();
    await advance(200);
    expect(c.getSnapshot().soundBlocked).toBe(true);
    await c.enableSound();
    expect(c.getSnapshot().soundBlocked).toBe(false);
    await c.dispose();
  });

  it("the tap on I'm ready lets a blocked voice play", async () => {
    w.autoplayBlocked = true;
    const c = new SessionController();
    await c.begin(settings());
    userSays();
    await advance(200);
    c.ready();
    await advance(10);
    expect(c.getSnapshot().soundBlocked).toBe(false);
    await c.dispose();
  });

  it("while the partner can't be heard, nothing the user says counts as an answer to it", async () => {
    const c = await inSession();
    c.skip();
    c.skip();
    await advance(100);
    voices[voices.length - 1].blockSound();
    expect(c.getSnapshot().soundBlocked).toBe(true);
    const now = performance.now() / 1000;
    const e = engine();
    e.handlers.onDetector({ type: "ai_audio_start", at: now });
    await advance(2000);
    e.handlers.onDetector({ type: "ai_audio_end", at: now + 2, startedAt: now });
    await advance(800);
    e.handlers.onMeasurement({ kind: "response", onset: now + 2.8, aiEnd: now + 2, aiStart: now, seconds: 0.8 });
    await advance(100);
    expect(answersFromLog(logOf(c))).toHaveLength(0);
    await c.dispose();
  });
});

describe("a partner that drops out", () => {
  const speedStart = (c: SessionController) => (c as unknown as { conductor: { schedule: { id: string; start: number }[] } }).conductor.schedule.find((r) => r.id === "speed")!.start;

  it("is not called gone for good when the next drill let its reconnect go: it is back for the next spoken round", async () => {
    const c = await inSession();
    await advance(500);
    expect(c.getSnapshot().voiceReady).toBe(true);
    // Two seconds before the drills (which run without the voice) it drops, and the reconnect is slow.
    await advance(speedStart(c) * 1000 - performance.now() - 2000);
    w.nextVoice = { readyMs: 8000 };
    voices[voices.length - 1].drop();
    await advance(500);
    expect(c.getSnapshot().notice).toMatch(/Reconnecting/);
    // The drills begin: the voice isn't needed, so the reconnect is let go. Nothing failed.
    await advance(4000);
    expect(c.getSnapshot().view?.round?.id).toBe("speed");
    expect(c.getSnapshot().voiceGone).toBe(false);
    expect(c.getSnapshot().notice ?? "").not.toMatch(/dropped out/);
    // Before Game speed the partner joins again as planned.
    w.nextVoice = { readyMs: 50 };
    await advance(154_000 - performance.now());
    expect(c.getSnapshot().view?.round?.id).toBe("game");
    expect(c.getSnapshot().voiceReady).toBe(true);
    expect(c.getSnapshot().voiceGone).toBe(false);
    await c.dispose();
  });

  it("a partner that is back is no longer called gone", async () => {
    const c = await inSession();
    await advance(500);
    // It drops and can't be brought back before the drills.
    w.nextVoice = new Error("no route");
    voices[voices.length - 1].drop();
    await advance(2000);
    expect(c.getSnapshot().voiceGone).toBe(true);
    expect(c.getSnapshot().notice).toMatch(/couldn't come back/);
    // Before Game speed the plan connects a voice again, and this time it works.
    w.nextVoice = { readyMs: 50 };
    await advance(154_000 - performance.now());
    expect(c.getSnapshot().view?.round?.id).toBe("game");
    expect(c.getSnapshot().voiceReady).toBe(true);
    expect(c.getSnapshot().voiceGone).toBe(false);
    expect(c.getSnapshot().notice ?? "").not.toMatch(/couldn't come back/);
    await c.dispose();
  });
});

describe("the first spoken round always has a voice to speak", () => {
  it("proof on, and the checks stop fitting during a slow mic check: Loosen up's opening reaches the voice", async () => {
    const c = new SessionController();
    await c.begin(settings({ proof: true, eventStartsAtMs: Date.now() + 10.5 * 60_000 }));
    userSays();
    await advance(60_000);
    expect(w.voices).toHaveLength(0);
    c.ready();
    await advance(3500);
    expect(w.voices).toHaveLength(1);
    expect(w.voices[0].instruct.length).toBeGreaterThan(0);
    await c.dispose();
  });
});

describe("Pause, Skip, Resume and Wrap up agree on whether the session is paused", () => {
  it("Pause in Loosen up, then Skip: the pause ends in the log before Speed starts, and later answers count", async () => {
    const c = await inSession();
    c.pause();
    await advance(2000);
    c.skip();
    const n = notes(c);
    const resume = n.findIndex((x) => x.action === "resume");
    const speed = n.findIndex((x) => x.round === "speed");
    expect(resume).toBeGreaterThanOrEqual(0);
    expect(resume).toBeLessThan(speed);
    expect(n.filter((x) => x.action === "resume")).toHaveLength(1);
    c.skip();
    await advance(100);
    const now = performance.now() / 1000;
    const e = engine();
    e.handlers.onDetector({ type: "ai_audio_start", at: now });
    await advance(2000);
    e.handlers.onDetector({ type: "ai_audio_end", at: now + 2, startedAt: now });
    await advance(800);
    e.handlers.onMeasurement({ kind: "response", onset: now + 2.8, aiEnd: now + 2, aiStart: now, seconds: 0.8 });
    await advance(100);
    expect(answersFromLog(logOf(c))).toHaveLength(1);
    await c.dispose();
  });

  it("Wrap up while paused: one pause end, then Lock in", async () => {
    const c = await inSession();
    c.skip();
    c.skip();
    c.pause();
    await advance(1000);
    c.wrapUp();
    const n = notes(c);
    expect(n.filter((x) => x.action === "resume")).toHaveLength(1);
    expect(n.findIndex((x) => x.action === "resume")).toBeLessThan(n.findIndex((x) => x.round === "lockin"));
    await c.dispose();
  });

  it("Pause at 59 s, resume at 65 s: Speed starts as Speed, with its sprint, and counts as run", async () => {
    const c = await inSession();
    await advance(59_000 - 3400);
    c.pause();
    await advance(6000);
    c.resume();
    await advance(100);
    const speedNote = notes(c).find((x) => x.round === "speed");
    expect(speedNote?.resumed).toBe(false);
    expect(speedRuns[speedRuns.length - 1]?.switchOnly).toBeFalsy();
    await c.dispose();
  });
});

describe("Lock in said in two parts around a pause", () => {
  it("both parts reach the key-point check, in order, without what was said while paused", async () => {
    const c = await inSession({ keyPoints: ["The deadline moves to March", "We need two more people"] });
    c.skip();
    c.skip();
    c.skip();
    await advance(500);
    const v = voices[voices.length - 1];
    v.hear(" The dead");
    v.hear("line moves to March.");
    await advance(1000);
    c.pause();
    await advance(3000);
    v.hear(" sorry, one second");
    await advance(2000);
    c.resume();
    await advance(500);
    v.hear(" We need two more people.");
    const t = lockInTranscript(logOf(c));
    expect(t).toBe("The deadline moves to March. We need two more people.");
    // Finish: the check gets both parts; the numbers export gets none of the words.
    c.skip();
    await advance(12_000);
    expect(c.getSnapshot().stage).toBe("summary");
    const calls = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.filter((x) => x[0] === "/api/check");
    expect(calls).toHaveLength(1);
    const body = JSON.parse((calls[0][1] as { body: string }).body);
    expect(body.transcript).toBe(t);
    expect(body.points).toEqual(["The deadline moves to March", "We need two more people"]);
    const exported = JSON.stringify(timelineOf(c.getSnapshot().results!.log));
    expect(exported).not.toMatch(/deadline|March|people|sorry/i);
    await c.dispose();
  });
});

describe("Lock in's key points: checking, heard, not heard, couldn't be checked", () => {
  const POINTS = ["The deadline moves to March", "We need two more people"];
  /** Into Lock in, say the first point, and finish. */
  async function finishWithPoints() {
    const c = await inSession({ keyPoints: POINTS });
    c.skip();
    c.skip();
    c.skip();
    await advance(500);
    voices[voices.length - 1].hear(" The deadline moves to March.");
    await advance(500);
    c.skip();
    await advance(12_000);
    expect(c.getSnapshot().stage).toBe("summary");
    return c;
  }
  const checkReply = (body: unknown, ok = true) =>
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => (url === "/api/check" ? { ok, json: async () => body } : { ok: false, json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(0) })),
    );

  beforeEach(() => {
    h.stored.clear();
    h.saves = 0;
  });

  it("a point the check didn't answer stays unknown, on screen and in the saved session", async () => {
    checkReply({ results: [{ point: POINTS[0], said: true }] });
    const c = await finishWithPoints();
    await advance(100);
    const r = c.getSnapshot().results!;
    expect(r.keyPointsCheck).toBe("checked");
    expect(r.keyPoints.map((k) => k.said)).toEqual([true, null]);
    const saved = h.stored.get(r.sessionId!) as { keyPoints: { said: boolean | null }[] };
    expect(saved.keyPoints.map((k) => k.said)).toEqual([true, null]);
    await c.dispose();
  });

  it("a failed check is 'couldn't be checked', never 'not heard'", async () => {
    checkReply({ error: "Check failed" }, false);
    const c = await finishWithPoints();
    await advance(100);
    const r = c.getSnapshot().results!;
    expect(r.keyPointsCheck).toBe("unavailable");
    expect(r.keyPoints.map((k) => k.said)).toEqual([null, null]);
    expect((h.stored.get(r.sessionId!) as { keyPoints: { said: unknown }[] }).keyPoints.map((k) => k.said)).toEqual([null, null]);
    await c.dispose();
  });

  it("while the check is out the points say 'checking'; Lock in with no words at all can't be checked", async () => {
    const pending = deferred<unknown>();
    vi.stubGlobal("fetch", vi.fn(async (url: string) => (url === "/api/check" ? { ok: true, json: () => pending.promise } : { ok: false, json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(0) })));
    const c = await finishWithPoints();
    expect(c.getSnapshot().results!.keyPointsCheck).toBe("checking");
    pending.resolve({ results: [{ point: POINTS[0], said: true }, { point: POINTS[1], said: false }] });
    await advance(100);
    expect(c.getSnapshot().results!.keyPointsCheck).toBe("checked");
    expect(c.getSnapshot().results!.keyPoints.map((k) => k.said)).toEqual([true, false]);
    await c.dispose();

    const quiet = await inSession({ keyPoints: POINTS });
    quiet.skip();
    quiet.skip();
    quiet.skip();
    await advance(1000);
    quiet.skip();
    await advance(12_000);
    expect(quiet.getSnapshot().results!.keyPointsCheck).toBe("unavailable");
    await quiet.dispose();
  });

  it("a session deleted before the check answers stays deleted", async () => {
    const pending = deferred<unknown>();
    vi.stubGlobal("fetch", vi.fn(async (url: string) => (url === "/api/check" ? { ok: true, json: () => pending.promise } : { ok: false, json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(0) })));
    const c = await finishWithPoints();
    await advance(100);
    const id = c.getSnapshot().results!.sessionId!;
    expect(h.stored.has(id)).toBe(true);
    h.stored.delete(id);
    pending.resolve({ results: [{ point: POINTS[0], said: true }, { point: POINTS[1], said: true }] });
    await advance(100);
    expect(h.stored.has(id)).toBe(false);
    expect(h.saves).toBe(1);
    await c.dispose();
  });
});

describe("one closing chime, from one owner", () => {
  const ends = () => w.chimes.filter((k) => k === "end").length;

  it("an ordinary finish rings once", async () => {
    const c = await inSession();
    await advance(320_000);
    expect(c.getSnapshot().stage).toBe("summary");
    expect(c.getSnapshot().results?.reason).toBe("time");
    expect(ends()).toBe(1);
    await c.dispose();
  });

  it("with the chime off in Settings, nothing rings", async () => {
    h.settings = { chimes: false };
    const c = await inSession();
    await advance(320_000);
    expect(c.getSnapshot().stage).toBe("summary");
    expect(w.chimes).toEqual([]);
    await c.dispose();
  });

  it("End mid-session rings once, after the closing line", async () => {
    const c = await inSession();
    await advance(20_000);
    c.end();
    await advance(15_000);
    expect(c.getSnapshot().results?.reason).toBe("user_ended");
    expect(ends()).toBe(1);
    await c.dispose();
  });

  it("too late to start: nothing ran, so nothing rings", async () => {
    const c = new SessionController();
    await c.begin(settings({ eventStartsAtMs: Date.now() + 200_000 }));
    userSays();
    await advance(200);
    c.ready();
    await advance(3500);
    expect(c.getSnapshot().results?.reason).toBe("too_late");
    expect(ends()).toBe(0);
    await c.dispose();
  });

  it("a rest session rings once when its second check ends (it has no closing line)", async () => {
    h.settings = { proof: true };
    const c = new SessionController();
    await c.begin(settings({ rest: true, proof: true }));
    userSays();
    await advance(200);
    c.ready();
    await advance(700_000);
    expect(c.getSnapshot().stage).toBe("summary");
    expect(c.getSnapshot().results?.kind).toBe("rest");
    expect(ends()).toBe(1);
    await c.dispose();
  });

  it("a recorded closing line that finishes loading after the session ended isn't played", async () => {
    w.nextVoice = "silent";
    w.decode = deferred<unknown>();
    const c = await inSession();
    c.end();
    await advance(15_000);
    expect(c.getSnapshot().stage).toBe("summary");
    w.decode.resolve({});
    await advance(100);
    expect(w.sourcesStarted).toBe(0);
    await c.dispose();
  });
});

describe("the plan is checked again at the mic check and when the countdown ends", () => {
  it("8:23 before the event: a full 5 minutes at Start; a slow mic check makes it Lock in only, and the screen says so", async () => {
    const c = new SessionController();
    await c.begin(settings({ eventStartsAtMs: Date.now() + (8 * 60 + 23) * 1000 + 500 }));
    expect(c.getSnapshot().planLabel).toBe("Your 5-minute warm-up");
    expect(c.getSnapshot().planChanged).toBe(false);
    userSays();
    await advance(30_000);
    expect(c.getSnapshot().planLabel).toBe("Lock in only · 2:00");
    expect(c.getSnapshot().planChanged).toBe(true);
    expect(c.getSnapshot().planNotice).toBe("Time has moved on: this is now Lock in only · 2:00.");
    c.ready();
    await advance(3500);
    expect(c.getSnapshot().view?.round?.id).toBe("lockin");
    await c.dispose();
  });

  it("permission granted so late that nothing fits: Start isn't left waiting for a partner that will never join", async () => {
    w.nextMic = deferred<void>();
    const c = new SessionController();
    // At Start, Lock in only (half a minute) still fits.
    void c.begin(settings({ eventStartsAtMs: Date.now() + (180 + 23 + 35) * 1000 }));
    await advance(10);
    expect(c.getSnapshot().planLabel).toBe("Lock in only · 0:30");
    // The browser's permission prompt sits there for 40 s.
    await advance(40_000);
    (w.nextMic as Deferred<void>).resolve();
    await advance(200);
    userSays();
    await advance(1500);
    const snap = c.getSnapshot();
    expect(snap.heardYou).toBe(true);
    // No voice is coming (there is no round for it), so the mic check must not wait for one.
    expect(w.voices).toHaveLength(0);
    expect(snap.voiceNeeded).toBe(false);
    c.ready();
    await advance(3500);
    expect(c.getSnapshot().results?.reason).toBe("too_late");
    await c.dispose();
  });

  it("the plan at the mic check can be a little longer than the one Start showed: that isn't announced as time moving on", async () => {
    const c = new SessionController();
    // Start allows 23 s for the mic check; 20 s of it unused is 20 s more for the warm-up.
    await c.begin(settings({ lengthMin: 10, eventStartsAtMs: Date.now() + (180 + 23 + 590) * 1000 }));
    const first = c.getSnapshot().planLabel;
    expect(first).toBe("Your 9:45 warm-up");
    userSays();
    await advance(2500);
    expect(c.getSnapshot().planLabel).toBe("Your 10-minute warm-up");
    expect(c.getSnapshot().planChanged).toBe(false);
    expect(c.getSnapshot().planNotice).toBeNull();
    await c.dispose();
  });

  it("more fits at the mic check than Start showed (Lock in only became a whole warm-up): shown, never called time moving on", async () => {
    const c = new SessionController();
    await c.begin(settings({ eventStartsAtMs: Date.now() + (180 + 23 + 290) * 1000 }));
    expect(c.getSnapshot().planLabel).toBe("Lock in only · 2:00");
    userSays();
    await advance(2500);
    expect(c.getSnapshot().planLabel).toBe("Your 5-minute warm-up");
    expect(c.getSnapshot().planNotice).toBeNull();
    await c.dispose();
  });

  it("a short plan that shrinks by 15 s steps during the mic check is shown, not called a change", async () => {
    const c = new SessionController();
    // Nine minutes before the event, ten asked for: a shorter warm-up that shrinks as the clock moves.
    await c.begin(settings({ lengthMin: 10, eventStartsAtMs: Date.now() + 9 * 60_000 }));
    const first = c.getSnapshot().planLabel;
    expect(first).toMatch(/^Your \d+(:\d\d|-minute) warm-up$/);
    userSays();
    await advance(32_000);
    expect(c.getSnapshot().planLabel).not.toBe(first);
    expect(c.getSnapshot().planLabel).toMatch(/^Your \d:\d\d warm-up$/);
    expect(c.getSnapshot().planChanged).toBe(false);
    expect(c.getSnapshot().planNotice).toBeNull();
    c.ready();
    await advance(3500);
    expect(c.getSnapshot().view?.round?.id).toBe("loosen");
    expect(c.getSnapshot().notice).toBeNull();
    await c.dispose();
  });

  it("the time runs out between I'm ready and the end of the countdown: a notice says what runs instead", async () => {
    const c = new SessionController();
    // At I'm ready a full warm-up still fits, with under a second to spare.
    await c.begin(settings({ eventStartsAtMs: Date.now() + 484_500 }));
    userSays();
    await advance(200);
    expect(c.getSnapshot().planLabel).toBe("Your 5-minute warm-up");
    await advance(500);
    c.ready();
    // The tab is throttled during the countdown: the wall clock moves on two seconds more.
    vi.setSystemTime(Date.now() + 2000);
    await advance(3500);
    expect(c.getSnapshot().view?.round?.id).toBe("lockin");
    expect(c.getSnapshot().notice).toMatch(/Lock in only/);
    await c.dispose();
  });
});

/** The voice speaks for `sec` seconds (what the audio engine reports), then stops. */
async function voiceTurn(sec = 2) {
  const e = engine();
  const at = performance.now() / 1000;
  e.handlers.onDetector({ type: "ai_audio_start", at });
  w.aiSpeaking = true;
  await advance(sec * 1000);
  w.aiSpeaking = false;
  e.handlers.onDetector({ type: "ai_audio_end", at: at + sec, startedAt: at });
  return at + sec;
}
/** The user starts answering `after` seconds after the voice stopped at `aiEnd`, and talks for `talkSec`. */
async function answer(aiEnd: number, after: number, talkSec = 3) {
  await advance(after * 1000);
  const e = engine();
  e.handlers.onDetector({ type: "speech_start", at: aiEnd + after, confirmedAt: aiEnd + after });
  e.handlers.onMeasurement({ kind: "response", onset: aiEnd + after, aiEnd, aiStart: aiEnd - 2, seconds: after });
  w.userSpeaking = true;
  await advance(talkSec * 1000);
  w.userSpeaking = false;
  e.handlers.onDetector({ type: "speech_end", at: aiEnd + after + talkSec });
}
const gameLog = (c: SessionController) => logOf(c).filter((x) => x.type === "game").map((x) => x.data?.step);

describe("Game speed: what the screen shows and what the voice is told", () => {
  it("a question handed to the voice isn't shown as asked until the voice has been saying it for a second", async () => {
    const c = await inSession();
    await advance(150_500);
    expect(c.getSnapshot().view?.round?.id).toBe("game");
    expect(gameLog(c)).toContain("ask");
    expect(c.getSnapshot().prompt).toBeNull();
    const e = engine();
    e.handlers.onDetector({ type: "ai_audio_start", at: performance.now() / 1000 });
    w.aiSpeaking = true;
    await advance(600);
    expect(c.getSnapshot().prompt).toBeNull();
    await advance(800);
    // Nothing typed, nothing said: the round opens on a question that works on its own.
    expect(c.getSnapshot().prompt?.kind).toBe("question");
    await c.dispose();
  });

  it("two quick starts during the wind-down: no offer to stop (the voice was told to ask nothing new)", async () => {
    h.sharpSec = 1.5;
    const c = await inSession();
    await advance(150_500);
    let end = await voiceTurn();
    await answer(end, 2.0, 20);
    // Into the round's last 12 s (it ends at 258.2 s): the voice has been told to wrap up.
    await advance(247_000 - performance.now());
    expect(logOf(c).some((x) => x.type === "note" && x.data?.handover === "game")).toBe(true);
    end = await voiceTurn(1.5);
    await answer(end, 0.8, 2);
    end = await voiceTurn(1.5);
    await answer(end, 0.8, 1);
    expect(c.getSnapshot().view?.round?.id).toBe("game");
    expect(logOf(c).filter((x) => x.type === "response_start").length).toBeGreaterThanOrEqual(3);
    const v = voices[voices.length - 1];
    expect(v.calls.context.some((t) => /Wrap up/.test(t))).toBe(false);
    expect(c.getSnapshot().offerEnd).toBe(false);
    expect(gameLog(c)).not.toContain("offer_end");
    await c.dispose();
  });

  it("more said after the voice's wrap-up and no answer: Lock in starts a few seconds later, not after the rest of the round in silence", async () => {
    const c = await inSession();
    await advance(150_500);
    let end = await voiceTurn();
    await answer(end, 2.0, 20);
    // The round ends at 258.2 s; the heads-up comes 12 s before.
    await advance(247_000 - performance.now());
    end = await voiceTurn(1.5);
    // Three seconds more from them (too long for a "thanks!"), 249 to 252, and the voice says nothing back.
    await answer(end, 0.5, 3);
    await advance(3_500);
    expect(c.getSnapshot().view?.round?.id).toBe("game");
    await advance(1_000);
    expect(c.getSnapshot().view?.round?.id).toBe("lockin");
    expect(logOf(c).some((x) => x.type === "note" && x.data?.advance === "game" && x.data?.next === "lockin")).toBe(true);
    await c.dispose();
  });

  it("an offer made before the wind-down is withdrawn when it starts", async () => {
    h.sharpSec = 1.5;
    const c = await inSession();
    // Past 70% of the session, before the wind-down: two sharp starts make the offer.
    await advance(228_000 - performance.now());
    let end = await voiceTurn();
    await answer(end, 0.8);
    end = await voiceTurn();
    await answer(end, 0.8);
    expect(c.getSnapshot().offerEnd).toBe(true);
    // The round ends at 258.2 s; the heads-up comes 12 s before.
    await advance(246_400 - performance.now());
    expect(logOf(c).some((x) => x.type === "note" && x.data?.handover === "game")).toBe(true);
    expect(c.getSnapshot().view?.round?.id).toBe("game");
    expect(c.getSnapshot().offerEnd).toBe(false);
    await c.dispose();
  });

  it("an answer begun over the voice's last word is never measured: its next question is handed over all the same, and the voice is told to ask it if it stays quiet", async () => {
    const c = await inSession();
    await advance(150_500);
    // Their opening line and a little more (a fair run), then the voice's first question.
    let end = await voiceTurn();
    await answer(end, 1.0, 22);
    end = await voiceTurn();
    await answer(end, 1.0, 4);
    const before = gameLog(c).length;
    const v = voices[voices.length - 1];
    // The voice asks the next one; they start answering before its last word is out.
    const e = engine();
    const at = performance.now() / 1000;
    e.handlers.onDetector({ type: "ai_audio_start", at });
    w.aiSpeaking = true;
    await advance(1800);
    e.handlers.onDetector({ type: "speech_start", at: at + 1.8, confirmedAt: at + 1.8 });
    e.handlers.onMeasurement({ kind: "interruption", onset: at + 1.8 });
    w.userSpeaking = true;
    await advance(200);
    w.aiSpeaking = false;
    e.handlers.onDetector({ type: "ai_audio_end", at: at + 2, startedAt: at });
    await advance(1500);
    expect(gameLog(c).slice(before)).toEqual([]);
    // Two seconds in, it is their answer: the question after it goes to the voice as silent context.
    await advance(1000);
    expect(gameLog(c).slice(before)).toEqual(["queue"]);
    await advance(2000);
    w.userSpeaking = false;
    e.handlers.onDetector({ type: "speech_end", at: at + 6.5 });
    // The voice says nothing. Four seconds on, it is told to speak: a few warm words and that question.
    const told = v.calls.instruct.length;
    await advance(3500);
    expect(v.calls.instruct.length).toBe(told);
    await advance(1000);
    expect(gameLog(c).slice(before)).toEqual(["queue", "pick_up"]);
    expect(v.calls.instruct.length).toBe(told + 1);
    expect(v.calls.instruct[told]).toMatch(/waiting for you/);
    const picked = logOf(c).filter((x) => x.type === "game").at(-1)!.data!;
    const queued = logOf(c).filter((x) => x.type === "game" && x.data?.step === "queue").at(-1)!.data!;
    expect(picked.text).toBe(queued.text);
    expect(v.calls.instruct[told]).toContain(String(picked.text).replace(/"/g, "'"));
    // Once: the silence isn't picked up twice.
    await advance(6000);
    expect(gameLog(c).slice(before)).toEqual(["queue", "pick_up"]);
    await c.dispose();
  });

  it("a planner that fails: built-in questions, said once on screen, and the round goes on", async () => {
    const c = await inSession({ material: "Asking the team to move Friday's deadline back one week to finish testing." });
    await advance(150_500);
    expect(c.getSnapshot().notice).toMatch(/built-in questions/);
    // Failed before Game speed, or still out when it began (the material's hash is real async work): either way, said.
    expect(logOf(c).some((x) => x.type === "error" && (x.data?.code === "plan_failed" || x.data?.code === "plan_not_ready"))).toBe(true);
    expect(c.getSnapshot().results).toBeNull();
    await c.dispose();
  });

  it("a planner that answers after Game speed began: the built-in questions carry on, and the results say so", async () => {
    const plan = deferred<unknown>();
    (fetch as unknown as ReturnType<typeof vi.fn>).mockImplementation(async (url: string) =>
      url === "/api/plan" ? plan.promise : { ok: false, json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(0) },
    );
    const c = await inSession({ material: "Asking the team to move Friday's deadline back one week to finish testing." });
    await advance(150_500);
    expect(c.getSnapshot().notice).toMatch(/built-in questions/);
    const before = voices[voices.length - 1].calls.context.length;
    plan.resolve({
      ok: true,
      json: async () => ({ bank: { source: "material", context: "Moving Friday's deadline.", opener: "Start that conversation with the team.", questions: [{ difficulty: "easy", text: "What can we still deliver by Friday?", followUps: [] }], keyPoints: [] } }),
    });
    await advance(1000);
    // Nothing from the late bank reaches the voice mid-round.
    expect(voices[voices.length - 1].calls.context.slice(before).join(" ")).not.toMatch(/Friday/);
    expect(logOf(c).some((x) => x.type === "note" && x.data?.bank === "material" && x.data?.late === true)).toBe(true);
    c.skip();
    c.skip();
    await advance(12_000);
    expect(c.getSnapshot().results?.bankSource).toBe("builtin");
    await c.dispose();
  });
});

describe("the audio engine stopped by the device (a call, Siri, the lock screen on a phone)", () => {
  it("is started again on its own when it can be", async () => {
    const c = await inSession();
    const ctx = w.contexts[w.contexts.length - 1];
    ctx.state = "suspended";
    await advance(2500);
    expect(ctx.state).toBe("running");
    expect(c.getSnapshot().soundBlocked).toBeFalsy();
    await c.dispose();
  });

  it("when it can't be, Enable sound is offered, and the tap starts it again", async () => {
    const c = await inSession();
    const ctx = w.contexts[w.contexts.length - 1];
    const resume = ctx.resume.bind(ctx);
    // Phones only allow it again from a tap.
    ctx.resume = async () => undefined;
    ctx.state = "suspended";
    await advance(2500);
    expect(c.getSnapshot().soundBlocked).toBe(true);
    ctx.resume = resume;
    await c.enableSound();
    expect(ctx.state).toBe("running");
    expect(c.getSnapshot().soundBlocked).toBe(false);
    await c.dispose();
  });

  it("when it comes back by itself after Enable sound was offered (the call ended), the offer goes away without a tap", async () => {
    const c = await inSession();
    const ctx = w.contexts[w.contexts.length - 1];
    const resume = ctx.resume.bind(ctx);
    ctx.resume = async () => undefined;
    ctx.state = "interrupted";
    await advance(3000);
    expect(c.getSnapshot().soundBlocked).toBe(true);
    // The device hands the audio back.
    ctx.resume = resume;
    ctx.state = "running";
    await advance(500);
    expect(c.getSnapshot().soundBlocked).toBe(false);
    expect(notes(c).filter((n) => n.sound).map((n) => n.sound)).toEqual(["blocked", "on"]);
    await c.dispose();
  });

  it("a tap on Enable sound while the device still holds the audio leaves the offer up", async () => {
    const c = await inSession();
    const ctx = w.contexts[w.contexts.length - 1];
    const resume = ctx.resume.bind(ctx);
    ctx.resume = async () => {
      throw new Error("held");
    };
    ctx.state = "interrupted";
    await advance(2500);
    expect(c.getSnapshot().soundBlocked).toBe(true);
    await c.enableSound();
    expect(c.getSnapshot().soundBlocked).toBe(true);
    // One stretch without sound in the log, not an "on" in the middle of the call.
    expect(notes(c).filter((n) => n.sound).map((n) => n.sound)).toEqual(["blocked"]);
    ctx.resume = resume;
    await c.enableSound();
    expect(c.getSnapshot().soundBlocked).toBe(false);
    await c.dispose();
  });

  it("Enable sound starts an engine a phone call interrupted, not only a suspended one", async () => {
    const c = await inSession();
    const ctx = w.contexts[w.contexts.length - 1];
    const resume = ctx.resume.bind(ctx);
    ctx.resume = async () => undefined;
    ctx.state = "interrupted";
    await advance(2500);
    expect(c.getSnapshot().soundBlocked).toBe(true);
    ctx.resume = resume;
    await c.enableSound();
    expect(ctx.state).toBe("running");
    expect(c.getSnapshot().soundBlocked).toBe(false);
    await c.dispose();
  });
});

/** Everything one voice connection was told, as one text. */
const told = (v: FakeVoice) => [...v.calls.instruct, ...v.calls.context].join("\n");
const gameAsk = (c: SessionController) => logOf(c).find((x) => x.type === "game" && x.data?.step === "ask");
const setNote = (c: SessionController) => logOf(c).find((x) => x.type === "note" && typeof x.data?.set === "string")?.data;

describe("a general warm-up: the later questions fit what is known, and work when nothing is", () => {
  it("nothing typed, nothing said: no setup is asked for, and Game speed opens on a question that works on its own", async () => {
    const c = await inSession();
    // The partner's hello asks what they're getting ready for, as conversation; nothing is required.
    expect(voices[0].calls.instruct[0]).toMatch(/ask what they're getting ready for/);
    await advance(150_500);
    expect(setNote(c)).toMatchObject({ set: "open", cue: "none" });
    expect(gameAsk(c)?.data).toMatchObject({ kind: "question", text: "Tell me about something you've enjoyed lately." });
    const v = voices[voices.length - 1];
    const start = v.calls.instruct.find((t) => t.startsWith("Round: Game speed")) ?? "";
    expect(start).toMatch(/Nothing is known about what's ahead for them, and nothing needs to be/);
    // No round is announced and nothing about the app's parts is explained.
    expect(start).not.toMatch(/time for game speed/i);
    expect(start).toMatch(/Don't announce a new part or explain what's coming/);
    // The fresh voice is told it's the same partner, and not to ask what's ahead a second time.
    expect(v.calls.context[0]).toMatch(/don't greet them again or ask again what they're getting ready for/);
    expect(v.calls.context[0]).not.toMatch(/Background on what they're preparing for/);
    await c.dispose();
  });

  it("a short note that names the kind of moment picks its built-in set: no planning request, and the note itself goes nowhere", async () => {
    const c = await inSession({ material: "best man speech" });
    // Too short for the planner: nothing is fetched for it.
    expect((fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.some(([url]) => url === "/api/plan")).toBe(false);
    // The partner knows the kind of moment from the start, in the app's own words, and doesn't ask them to repeat it.
    expect(voices[0].calls.context.join(" ")).toMatch(/Background on what they're preparing for: a speech or a toast/);
    expect(voices[0].calls.instruct[0]).toMatch(/one easy question about what's ahead/);
    expect(voices[0].calls.instruct[0]).not.toMatch(/ask what they're getting ready for/);
    await advance(150_500);
    expect(setNote(c)).toMatchObject({ set: "speech", cue: "typed" });
    expect(gameAsk(c)?.data).toMatchObject({ kind: "opener", text: "Say your first line as if everyone just turned to listen." });
    // A first line isn't timed against a target length.
    expect(gameAsk(c)?.data?.openerMin).toBeUndefined();
    for (const v of voices) expect(told(v)).not.toMatch(/best man/i);
    await c.dispose();
  });

  it("a note the app can't place still means something is ahead: the general first-sentence prompt, and their words stay here", async () => {
    const c = await inSession({ material: "my daughter's recital" });
    expect(voices[0].calls.instruct[0]).toMatch(/ask what they're getting ready for/);
    await advance(150_500);
    expect(setNote(c)).toMatchObject({ set: "ahead", cue: "typed" });
    expect(gameAsk(c)?.data?.text).toMatch(/first sentence you'll actually use/);
    for (const v of voices) expect(told(v)).not.toMatch(/recital|daughter/i);
    await c.dispose();
  });

  it("said only aloud: the kind of moment is read from their own words on the device, and only its fixed label reaches the new voice", async () => {
    const c = await inSession();
    voices[0].hear(" I have");
    voices[0].hear(" a job inter");
    voices[0].hear("view at Acme in twenty minutes");
    await advance(150_500);
    expect(setNote(c)).toMatchObject({ set: "interview", cue: "said" });
    expect(gameAsk(c)?.data).toMatchObject({ kind: "opener", text: "Tell me a little about yourself." });
    const v = voices[voices.length - 1];
    expect(v.calls.context[0]).toMatch(/Background on what they're preparing for: a job interview/);
    expect(v.calls.instruct.find((t) => t.startsWith("Round: Game speed"))).toMatch(/What's ahead for them: a job interview\. Don't ask them again what it is\./);
    // The label, never their sentence: nothing is passed on from one voice to the next.
    expect(told(v)).not.toMatch(/Acme|twenty minutes/);
    await c.dispose();
  });

  it("what they said they don't have isn't taken as what's ahead", async () => {
    const c = await inSession();
    voices[0].hear("I don't have an interview or anything, I'm just trying this out");
    await advance(150_500);
    expect(setNote(c)).toMatchObject({ set: "open", cue: "none" });
    await c.dispose();
  });

  it("a start time and nothing else: something is ahead, so the first-sentence prompt", async () => {
    const c = await inSession({ eventStartsAtMs: Date.now() + 40 * 60_000 });
    await advance(150_500);
    expect(setNote(c)).toMatchObject({ set: "ahead", cue: "time" });
    await c.dispose();
  });

  it("notes the planner couldn't read in time: the round starts on time on the built-in set the notes point to", async () => {
    const c = await inSession({ material: "Project update for the platform team on Thursday: the migration is two weeks behind and I need a decision on scope." });
    await advance(150_500);
    expect(c.getSnapshot().view?.round?.id).toBe("game");
    expect(setNote(c)).toMatchObject({ set: "update", cue: "typed" });
    expect(gameAsk(c)?.data?.text).toBe("Give me the headline you want the team to hear.");
    expect(c.getSnapshot().notice).toMatch(/built-in questions/);
    await c.dispose();
  });

  it("notes the planner read: its questions are used, and no built-in set is chosen", async () => {
    const bank = { source: "material", context: "Asking the team to move Friday's deadline.", opener: "Start that conversation with the team.", questions: [{ difficulty: "easy", text: "What can we still deliver by Friday?", followUps: [] }], keyPoints: [] };
    (fetch as unknown as ReturnType<typeof vi.fn>).mockImplementation(async (url: string) =>
      url === "/api/plan" ? { ok: true, json: async () => ({ bank }) } : { ok: false, json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(0) },
    );
    const c = new SessionController();
    await c.begin(settings({ material: "I need to ask the team to move Friday's deadline back one week to finish testing." }));
    await vi.waitFor(() => expect(logOf(c).some((x) => x.type === "note" && x.data?.bank === "material")).toBe(true), { timeout: 5000 });
    userSays();
    await advance(200);
    c.ready();
    await advance(3200 + 150_500);
    expect(setNote(c)).toBeUndefined();
    expect(gameAsk(c)?.data).toMatchObject({ kind: "opener", text: "Start that conversation with the team." });
    // Their own opening may run to several sentences: the voice holds through its pauses.
    const start = voices[voices.length - 1].calls.instruct.find((t) => t.startsWith("Round: Game speed")) ?? "";
    expect(start).toMatch(/Stay completely silent while they speak and through their pauses/);
    await c.dispose();
  });

  it("two warm-ups in a row on different things: nothing from the first reaches the second", async () => {
    const first = await inSession({ material: "job interview" });
    await advance(150_500);
    expect(setNote(first)).toMatchObject({ set: "interview" });
    await first.dispose();
    const from = voices.length;
    const second = await inSession();
    await advance(150_500);
    expect(setNote(second)).toMatchObject({ set: "open", cue: "none" });
    for (const v of voices.slice(from)) expect(told(v)).not.toMatch(/interview/i);
    await second.dispose();
  });

  it("the first prompt changes from one visit to the next", async () => {
    const texts: unknown[] = [];
    for (const visits of [0, 1, 2]) {
      h.visits = visits;
      const c = await inSession();
      await advance(150_500);
      texts.push(gameAsk(c)?.data?.text);
      await c.dispose();
    }
    expect(new Set(texts).size).toBe(3);
  });

  it("the first thing they say gets a follow-up made from their words; the screen doesn't show words the voice won't say", async () => {
    const c = await inSession({ material: "wedding toast" });
    await advance(150_500);
    const v = voices[voices.length - 1];
    await answer(await voiceTurn(2), 1.2, 6);
    const queued = logOf(c).filter((x) => x.type === "game" && x.data?.step === "queue");
    expect(queued[0]?.data).toMatchObject({ kind: "follow_up", free: true });
    expect(v.calls.context[v.calls.context.length - 1]).toMatch(/thank them for it in a few words and ask one short follow-up about something specific they just said, in your own words\. If nothing stands out, ask: "What little detail in it makes you smile\?"/);
    const end = await voiceTurn(2);
    expect(c.getSnapshot().prompt?.kind).toBe("follow_up");
    await answer(end, 1.0, 5);
    // With most of the round left, one second take may be invited; otherwise the next question.
    const next = logOf(c).filter((x) => x.type === "game" && x.data?.step === "queue")[1];
    expect(next?.data?.kind).toBe("second_take");
    expect(v.calls.context[v.calls.context.length - 1]).toMatch(/if it gave you a clear, concrete detail, invite one short second take: ask them to say their first line once more.*never as a correction.*If no clear detail came up, skip the second take and ask: "/);
    await c.dispose();
  });
});

describe("the greeting", () => {
  it("with material the planner read, the first round doesn't ask what they're getting ready for", async () => {
    const bank = { source: "material", context: "A pitch to the city council for a new bike lane on Elm Street.", opener: "Give your opening.", questions: [{ difficulty: "easy", text: "Who uses Elm Street today?", followUps: [] }], keyPoints: [] };
    (fetch as unknown as ReturnType<typeof vi.fn>).mockImplementation(async (url: string) =>
      url === "/api/plan" ? { ok: true, json: async () => ({ bank }) } : { ok: false, json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(0) },
    );
    const c = new SessionController();
    await c.begin(settings({ mode: "presentation", material: "Elm Street bike lane pitch: safety numbers, cost, timeline, who it helps." }));
    // The bank is read before round one (its cache key is hashed off the main thread, so wait for it).
    await vi.waitFor(() => expect(logOf(c).some((x) => x.type === "note" && x.data?.bank === "material")).toBe(true), { timeout: 5000 });
    userSays();
    await advance(200);
    c.ready();
    await advance(3700);
    const v = voices[voices.length - 1];
    const first = v.calls.instruct[0] ?? "";
    expect(first).toMatch(/Greet the user/);
    expect(first).not.toMatch(/ask what they're getting ready for/);
    expect(first).toMatch(/one easy question about what's ahead/);
    await c.dispose();
  });
});

describe("Lock in only", () => {
  it("no greeting and no introduction: the voice invites the one thing at once", async () => {
    const c = await inSession({ eventStartsAtMs: Date.now() + 330_000 });
    expect(c.getSnapshot().view?.round?.id).toBe("lockin");
    await advance(500);
    const first = voices[voices.length - 1].calls.instruct[0] ?? "";
    expect(first).toMatch(/Say the one thing you want them to remember, just as you'll say it in the room\./);
    expect(first).not.toMatch(/introduce yourself|getting ready for/i);
    // Two minutes is room for a second pass, offered only if there's clearly time.
    expect(first).toMatch(/Only if there's clearly time left/);
    await c.dispose();
  });

  /** Lock in only: the voice asks, the user says their piece for 10 s, then the voice says `reply`. */
  async function lockInExchange(reply: string, replySec: number) {
    const c = await inSession({ eventStartsAtMs: Date.now() + 330_000 });
    expect(c.getSnapshot().view?.round?.id).toBe("lockin");
    const v = voices[voices.length - 1];
    const e = engine();
    const now = () => performance.now() / 1000;
    const voiceSays = async (text: string, sec: number) => {
      const from = now();
      w.aiSpeaking = true;
      e.handlers.onDetector({ type: "ai_audio_start", at: from });
      v.say(text);
      await advance(sec * 1000);
      w.aiSpeaking = false;
      e.handlers.onDetector({ type: "ai_audio_end", at: now(), startedAt: from });
    };
    await voiceSays("Say the one thing you want them to remember, just as you'll say it in the room.", 4);
    await advance(1500);
    w.userSpeaking = true;
    userSays(now());
    await advance(10_000);
    w.userSpeaking = false;
    e.handlers.onDetector({ type: "speech_end", at: now() });
    await advance(1200);
    await voiceSays(reply, replySec);
    const log = () => (c as unknown as { log: { events: import("@/lib/events/log").LogEvent[] } }).log.events;
    return { c, log, endedAt: now() };
  }

  it("once the voice has reflected back what they said, the closing line comes a beat later, not after a silence", async () => {
    const { c, log, endedAt } = await lockInExchange("You said the deadline moves a week, and that the team can carry it. You're ready.", 5);
    await advance(3200);
    const closing = log().find((x) => x.type === "note" && x.data?.closing === true);
    expect(closing).toBeTruthy();
    expect(closing!.t).toBeGreaterThan(0);
    expect(log().some((x) => x.type === "note" && x.data?.lockinDone === true)).toBe(true);
    await advance(15_000);
    expect(c.getSnapshot().results?.reason).toBe("lockin_done");
    expect(performance.now() / 1000 - endedAt).toBeLessThan(60);
    await c.dispose();
  });

  it("one more point after \"You're ready.\" that the voice doesn't answer: the closing line comes a few seconds later, not at the planned end", async () => {
    const { c, log } = await lockInExchange("You said the deadline moves a week. You're ready.", 4);
    const e = engine();
    const now = () => performance.now() / 1000;
    await advance(1000);
    w.userSpeaking = true;
    userSays(now());
    await advance(6000);
    w.userSpeaking = false;
    e.handlers.onDetector({ type: "speech_end", at: now() });
    const closed = () => log().some((x) => x.type === "note" && x.data?.lockinDone === true);
    await advance(3500);
    expect(closed()).toBe(false);
    await advance(1000);
    expect(closed()).toBe(true);
    await advance(15_000);
    expect(c.getSnapshot().results?.reason).toBe("lockin_done");
    await c.dispose();
  });

  it("a sentence that only passes through the word \"ready\" doesn't end Lock in at their next pause", async () => {
    // The voice's words arrive in small pieces: "Got it. Are you ready" is not where its turn ends.
    const c = await inSession({ eventStartsAtMs: Date.now() + 330_000 });
    const v = voices[voices.length - 1];
    const e = engine();
    const now = () => performance.now() / 1000;
    const log = () => (c as unknown as { log: { events: import("@/lib/events/log").LogEvent[] } }).log.events;
    const voiceSays = async (pieces: string[], sec: number) => {
      const from = now();
      w.aiSpeaking = true;
      e.handlers.onDetector({ type: "ai_audio_start", at: from });
      for (const p of pieces) {
        v.say(p);
        await advance((sec * 1000) / pieces.length);
      }
      w.aiSpeaking = false;
      e.handlers.onDetector({ type: "ai_audio_end", at: now(), startedAt: from });
    };
    const userTalks = async (sec: number) => {
      w.userSpeaking = true;
      userSays(now());
      await advance(sec * 1000);
      w.userSpeaking = false;
      e.handlers.onDetector({ type: "speech_end", at: now() });
    };
    await voiceSays([" Say your three points, just as you'll say them in the room."], 4);
    await advance(1500);
    await userTalks(6);
    await advance(1200);
    await voiceSays([" Got it.", " Are", " you", " ready", " for the second one?"], 2.5);
    await advance(1000);
    await userTalks(5);
    // They stop to think about the third: nothing closes.
    await advance(8000);
    expect(log().some((x) => x.type === "note" && (x.data?.closing === true || x.data?.lockinDone === true))).toBe(false);
    expect(c.getSnapshot().stage).toBe("session");
    await c.dispose();
  });

  it("their points said and no answer at all: the closing line comes after a long quiet, not at the planned end", async () => {
    const c = await inSession({ eventStartsAtMs: Date.now() + 330_000 });
    const v = voices[voices.length - 1];
    const e = engine();
    const now = () => performance.now() / 1000;
    const log = () => (c as unknown as { log: { events: import("@/lib/events/log").LogEvent[] } }).log.events;
    const from = now();
    w.aiSpeaking = true;
    e.handlers.onDetector({ type: "ai_audio_start", at: from });
    v.say(" Say your three points, just as you'll say them in the room.");
    await advance(4000);
    w.aiSpeaking = false;
    e.handlers.onDetector({ type: "ai_audio_end", at: now(), startedAt: from });
    await advance(1500);
    w.userSpeaking = true;
    userSays(now());
    await advance(9000);
    w.userSpeaking = false;
    e.handlers.onDetector({ type: "speech_end", at: now() });
    // A pause to think is left alone.
    await advance(9000);
    expect(log().some((x) => x.type === "note" && x.data?.lockinDone === true)).toBe(false);
    await advance(4000);
    expect(log().some((x) => x.type === "note" && x.data?.lockinDone === true)).toBe(true);
    expect(log().some((x) => x.type === "note" && x.data?.closing === true)).toBe(true);
    await c.dispose();
  });

  for (const [what, reply, sec] of [
    ["an mm-hm", "Mm-hm.", 0.6],
    ["a prompt for the next point", "Good. Now say the last one, when you're ready.", 2.5],
  ] as const)
    it(`${what} while they gather the next thought doesn't close it`, async () => {
      const { c, log } = await lockInExchange(reply, sec);
      await advance(6000);
      expect(log().some((x) => x.type === "note" && (x.data?.closing === true || x.data?.lockinDone === true))).toBe(false);
      expect(c.getSnapshot().stage).toBe("session");
      await c.dispose();
    });

  it("the voice's words stay on the device: the log keeps only counts and yes/no marks", async () => {
    const { c, log } = await lockInExchange("You said the deadline moves a week. You're ready.", 4);
    const said = log().filter((x) => x.type === "ai_transcript");
    expect(said.length).toBeGreaterThan(0);
    for (const x of said) for (const v of Object.values(x.data ?? {})) expect(typeof v === "number" || typeof v === "boolean").toBe(true);
    expect(said.some((x) => x.data?.ready === true)).toBe(true);
    await c.dispose();
  });

  it("with one typed point, Lock in asks for that one, not three", async () => {
    const c = await inSession({ keyPoints: ["The deadline moves a week"] });
    c.skip();
    c.skip();
    c.skip();
    await advance(500);
    const t = voices[voices.length - 1].calls.instruct.at(-1) ?? "";
    expect(t).toMatch(/the one point they wrote down/);
    expect(t).not.toMatch(/three/);
    await c.dispose();
  });
});
