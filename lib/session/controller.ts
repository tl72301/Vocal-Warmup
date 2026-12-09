import { builtinBank } from "@/content/game";
import { LINES, PROOF_LINES } from "@/content/drills";
import { CLOSING_LINES, GAME_OFFER_END, gameMoveOn, gameNext, gameNudge, gameStart, roundEnding, roundInstruction, voiceBackground } from "@/content/rounds";
import { AudioEngine } from "@/lib/audio/engine";
import { toDb } from "@/lib/audio/detectors";
import type { Measurement } from "@/lib/audio/turns";
import { ClipPlayer } from "@/lib/audio/clips";
import { CLOSING_LEAD_SEC, Conductor, type Effect, type ScheduledRound } from "@/lib/conductor/conductor";
import { CLOCK_SAMPLE_SEC, type ClockSample } from "@/lib/audio/clock";
import type { Span } from "@/lib/scoring/backchannel";
import { isByCode, isCheck, type LengthMin, type Mode, type RoundId } from "@/lib/conductor/plan";
import { ProofRunner, type ProofState } from "@/lib/proof/runner";
import { SpeedRound, speedApi, type SpeedState } from "@/lib/drills/speed-round";
import { OpenerTimer, openerWindow } from "@/lib/drills/opener";
import { GameSpeed, type GameStep, type Prompt } from "@/lib/game/game-speed";
import { getBank, hasMaterial } from "@/lib/plan/client";
import type { QuestionBank } from "@/lib/plan/types";
import { clockFromLog, answersFromLog, lockInTranscript, proofFromLog, scoreInputFromLog } from "@/lib/scoring/from-log";
import { SCORE_VERSION, DEFAULT_THRESHOLDS, dialValue, scoreSession, type Scorecard, type Sprint, type Thresholds } from "@/lib/scoring/score";
import { bestsFor, saveSession, thresholdsFor, updateSession, visibleNow } from "@/lib/store/db";
import { EventLog, type LogEvent } from "@/lib/events/log";
import { SESSION_LIVE_CAP_SEC, loadSettings } from "@/lib/settings";
import { BARGE_RELEASE_SEC, bargeDue, shouldDuck } from "@/lib/session/barge";
import { readResponse, type AiWords } from "@/lib/session/respond";
import { exchangeDone } from "@/lib/session/wind-down";
import { chime as playChime, unlockChimes } from "@/lib/sound/chime";
import { BudgetAdapter } from "@/lib/voice/budget-adapter";
import { LiveAdapter } from "@/lib/voice/live-adapter";
import { MockAdapter } from "@/lib/voice/mock-adapter";
import { RealtimeAdapter } from "@/lib/voice/realtime-adapter";
import { QueuedVoice } from "@/lib/voice/queued";
import type { VoiceAdapterHandlers, VoiceModelId } from "@/lib/voice/types";

/**
 * Runs one warm-up in the browser: the conductor decides, this carries it out.
 * Effects become voice commands, chimes and fades; audio detector events feed
 * back in. Everything is logged with the session clock (performance.now) and,
 * for audio events, the exact audio-clock time.
 */

export type Stage = "setup" | "preflight" | "countdown" | "session" | "closing" | "summary" | "error";

export interface SessionSettings {
  mode: Mode;
  lengthMin: LengthMin;
  eventStartsAtMs: number | null;
  voiceModel: VoiceModelId;
  voice: string;
  /** Run just this round (the scorecard's extra speed round). */
  only?: { round: RoundId; sec: number };
  /** Pasted material (job description, notes, outline). Sent once to /api/plan. */
  material?: string;
  /** The user's three key points for Lock in. */
  keyPoints?: string[];
  /** Presentation: how long the opening should take. */
  presentationTargetSec?: number;
  /** Show the partner's words as text while it speaks (Settings; off by default). */
  captions?: boolean;
  /** Proof mode: a number check before round 1 and after Lock in. */
  proof?: boolean;
  /** A rest session: the two checks with quiet time between, no warm-up. */
  rest?: boolean;
}

export interface KeyPointResult {
  point: string;
  /** Whether it came up in Lock in (yes/no from the check model); null when it couldn't be checked. */
  said: boolean | null;
}

export interface SessionResults {
  mode: Mode;
  planKind: string;
  plannedSec: number;
  ranSec: number;
  offsetSec: number;
  beforeEventSec: number | null;
  reason: string;
  roundsRun: string[];
  responseStarts: number[];
  firstWords: number[];
  interruptions: number;
  yieldSec: number[];
  startedAtMs: number;
  endedAtMs: number;
  log: LogEvent[];
  scorecard: Scorecard;
  sprints: Sprint[];
  thresholds: Thresholds;
  /** The best Warm-up score in this mode before this session, and how many sessions there were. */
  bests: { warmup: number | null; count: number };
  eventStartsAtMs: number | null;
  keyPoints: KeyPointResult[];
  /** Where Game speed's questions came from. */
  bankSource: QuestionBank["source"] | null;
  /** Seconds of live voice used (0 for the test voice). */
  liveSec: number;
  /** Proof mode: the longest string said backwards before and after (null when off). */
  proof: { before: number | null; after: number | null } | null;
  kind: "warmup" | "rest";
  /** The id it is saved under on this device, or null when it isn't saved (an extra round, or no round ran). */
  sessionId: string | null;
}

export interface Snapshot {
  stage: Stage;
  settings: SessionSettings | null;
  micLevel: number;
  /** The partner's voice level, 0–1 (drives its rippling edge). */
  aiLevel: number;
  /** The partner's current words, when captions are on. */
  caption: string | null;
  heardYou: boolean;
  voiceReady: boolean;
  userSpeaking: boolean;
  aiSpeaking: boolean;
  view: ReturnType<Conductor["view"]> | null;
  closingLine: string | null;
  notice: string | null;
  results: SessionResults | null;
  /** The Speed round's state while drills run. */
  speed: SpeedState | null;
  /** The warm-up dial, 0–1 (never shown as a number). */
  dial: number | null;
  lastSprint: { category: string; count: number } | null;
  /** Game speed: the prompt the voice was last asked to give (shown as a caption). */
  prompt: Prompt | null;
  /** The early-end offer is open: show "Wrap up now". */
  offerEnd: boolean;
  /** Whether the mic check waits for the voice. False when the session opens with a round run by code (an extra speed round, a number check, a rest session). */
  voiceNeeded: boolean;
  /** Proof mode: where the number check is (listen, answer…). Never a result. */
  proof: ProofState | null;
}

const EMPTY: Snapshot = {
  stage: "setup",
  settings: null,
  micLevel: 0,
  aiLevel: 0,
  caption: null,
  heardYou: false,
  voiceReady: false,
  userSpeaking: false,
  aiSpeaking: false,
  view: null,
  closingLine: null,
  notice: null,
  results: null,
  speed: null,
  dial: null,
  lastSprint: null,
  prompt: null,
  offerEnd: false,
  voiceNeeded: true,
  proof: null,
};

/** The chime, unless the user turned it off in Settings. */
const chime = (kind: Parameters<typeof playChime>[0]) => {
  if (loadSettings().chimes) playChime(kind);
};

/** Captions keep roughly the partner's current sentence or two. */
const CAPTION_CHARS = 220;

/** A voice connection that isn't up by now has failed. */
const CONNECT_TIMEOUT_SEC = 15;
/** How many times a session tries to bring a dropped voice back. */
const MAX_RECONNECTS = 2;
const VOICE_LOST = "Your partner dropped out and couldn't come back. The clock is still running: keep going out loud on your own, or tap End. You'll still finish on time.";
/** Tell the voice a spoken round is ending this long before it does, so it wraps up instead of being cut off. */
const HANDOVER_SEC = 12;

const mono = () => performance.now() / 1000;
/** An automated speaker is driving this session (tests/robot): show it the session's state. */
const ROBOT = typeof window !== "undefined" && new URLSearchParams(window.location.search).has("robot");

export class SessionController {
  private snap: Snapshot = EMPTY;
  private listeners = new Set<() => void>();
  private conductor: Conductor | null = null;
  private engine: AudioEngine | null = null;
  private voice: QueuedVoice | null = null;
  /** Counts voice connections, so a round knows whether its voice is new. */
  private voiceGen = 0;
  private roundVoiceGen = 0;
  /** What the voice's mic input should be (applied when a new voice gets ready). */
  private voiceMuted = true;
  private bank: QuestionBank | null = null;
  private game: GameSpeed | null = null;
  private opener = new OpenerTimer();
  /** The queued prompt, shown as the caption once the voice starts speaking it. */
  private captionNext: Prompt | null = null;
  /** The user's own quickest session median, once they have three sessions (for the early-end offer). */
  private sharpSec: number | null = null;
  private mic: MediaStream | null = null;
  private log: EventLog | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private wakeLock: { release: () => Promise<void> } | null = null;
  private ai = { lastStart: null as number | null, lastEnd: null as number | null };
  private measurements: Measurement[] = [];
  private roundsRun: string[] = [];
  private level = 0;
  private aiLvl = 0;
  private aiText = "";
  private captionStale = false;
  /** Live-voice seconds: billed from connect to close, muted or not. */
  private liveSec = 0;
  private liveSince: number | null = null;
  private liveCapped = false;
  private duck = { pause: false, barge: false, drill: false };
  private bargeAt: number | null = null;
  private roundsStartWall = 0;
  private reconnecting = false;
  private bargeDuckAt = 0;
  /** When the voice was last told to cut in on a long answer. */
  private cutInAt = -Infinity;
  private reconnects = 0;
  private disposed = false;
  private speedRound: SpeedRound | null = null;
  private proofRunner: ProofRunner | null = null;
  private proofClips: ClipPlayer | null = null;
  private proofRec: MediaRecorder | null = null;
  private drillBus: GainNode | null = null;
  private thresholds: Thresholds = DEFAULT_THRESHOLDS;
  private responsesSeen = 0;
  private sprints: Sprint[] = [];
  private paused = false;
  /** The round index whose wrap-up heads-up the voice has had (see HANDOVER_SEC). */
  private headsUpFor = -1;
  /** Game speed's last seconds: no new questions, so the round ends on a finished answer. */
  private windingDown = false;
  /** When the voice was told the current round is ending, and when the user last spoke. */
  private handoverAt: number | null = null;
  private userHeardAt: number | null = null;
  /** When the user's speech since the voice's last sound began (lib/session/wind-down.ts). */
  private userFrom: number | null = null;
  private userWasSpeaking = false;
  /** Recent speech and AI sounds (audio clock), to tell a backchannel from a real turn. */
  private userSpeech: Span[] = [];
  private speechOpen: number | null = null;
  private aiOpenAt: number | null = null;
  private lastAiSound: Span | null = null;
  /** The partner's recent words as counts, with when they arrived (session seconds). */
  private aiSaid: AiWords[] = [];
  /** Game speed: whether the voice has actually asked something since the round began (or resumed). */
  private gameAskHeard = false;
  private gameAskAt = 0;
  /** Recent samples of the audio clock against real time (the last two minutes). */
  private clockSamples: ClockSample[] = [];
  private lastClockSample = -Infinity;

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getSnapshot = () => this.snap;

  private set(patch: Partial<Snapshot>): void {
    this.snap = { ...this.snap, ...patch };
    for (const l of this.listeners) l();
  }

  /** Start the mic check. Call from a tap: it unlocks audio on mobile. */
  async begin(settings: SessionSettings): Promise<void> {
    unlockChimes();
    const ctx = new AudioContext({ latencyHint: "interactive" });
    const clock = (() => {
      const t0 = performance.now();
      return () => performance.now() - t0;
    })();
    this.log = new EventLog(clock);
    this.conductor = new Conductor({ mode: settings.mode, lengthMin: settings.lengthMin, eventStartsAtMs: settings.eventStartsAtMs, only: settings.only, proof: settings.proof, rest: settings.rest });
    void thresholdsFor(settings.mode).then((r) => {
      this.thresholds = r.thresholds;
      this.sharpSec = r.sharpSec;
    });
    // The question bank: built from the material while the mic check and first rounds run.
    const t0 = performance.now();
    void getBank(settings.mode, settings.material)
      .then((b) => {
        this.bank = b;
        this.log?.add("note", { bank: b.source, questions: b.questions.length, ms: Math.round(performance.now() - t0) });
        if (this.voice && b.context) this.voice.addContext(voiceBackground(b.context, false));
      })
      .catch(() => {
        this.bank = builtinBank(settings.mode);
        this.log?.add("error", { code: "plan_failed" });
      });
    this.set({ ...EMPTY, stage: "preflight", settings, voiceNeeded: this.conductor.voiceAtStart });
    this.log.add("session_start", { mode: settings.mode, lengthMin: settings.lengthMin, voiceModel: settings.voiceModel, hasEventTime: settings.eventStartsAtMs !== null });
    try {
      this.mic = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
      });
      this.engine = new AudioEngine({
        onFrames: (fs) => {
          const f = fs[fs.length - 1];
          if (!f) return;
          // Both clocks every half second: the audio clock can run slow (lib/audio/clock.ts).
          const wall = mono();
          if (wall - this.lastClockSample >= CLOCK_SAMPLE_SEC) {
            this.lastClockSample = wall;
            const audio = f.t + 0.01;
            this.clockSamples = [...this.clockSamples.slice(-239), { audio, wall }];
            this.log?.add("clock", { wall: +wall.toFixed(3) }, +audio.toFixed(4));
          }
          const l = Math.min(1, Math.max(0, (toDb(f.mic) + 62) / 50));
          this.level = l > this.level ? l : this.level * 0.85 + l * 0.15;
          const a = Math.min(1, Math.max(0, (toDb(f.ai) + 62) / 50));
          this.aiLvl = a > this.aiLvl ? a : this.aiLvl * 0.85 + a * 0.15;
        },
        onDetector: (e) => this.onDetector(e),
        onMeasurement: (m) => this.onMeasurement(m),
      });
      await this.engine.init(ctx);
      this.engine.connectMic(this.mic);
      // If the mic stops mid-session (unplugged, Bluetooth dropped), say so: nothing after it can be measured.
      for (const t of this.mic.getAudioTracks())
        t.addEventListener("ended", () => {
          this.log?.add("error", { code: "mic_ended" });
          if (["preflight", "countdown", "session"].includes(this.snap.stage)) this.set({ notice: "Your microphone stopped. Check it's connected; until then, nothing you say can be heard or measured." });
        });
      // Drill prompts play to the speakers and into the analyzer's AI input.
      this.drillBus = ctx.createGain();
      this.drillBus.connect(ctx.destination);
      this.engine.connectAiNode(this.drillBus);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.fail(/Permission|NotAllowed/i.test(msg) ? "Microphone access was blocked. Allow the mic for this site and try again." : `Couldn't start the microphone: ${msg}`);
      return;
    }
    this.timer = setInterval(() => this.tick(), 100);
    // A closed tab should hang up, not leave the session to time out.
    window.addEventListener("pagehide", this.onPageHide);
    this.apply(this.conductor.beginPreflight());
  }

  /** The user is ready: 3, 2, 1. */
  /** The mic check's "Try again": the partner couldn't connect. */
  retryVoice(): void {
    if (this.snap.stage !== "preflight" || this.voice || !this.conductor?.voiceAtStart) return;
    this.set({ notice: null });
    void this.connectVoice();
  }

  ready(): void {
    if (!this.conductor || this.snap.stage !== "preflight") return;
    unlockChimes();
    this.apply(this.conductor.startCountdown(mono()));
    this.set({ stage: "countdown" });
    void this.holdScreenAwake();
  }

  pause(): void {
    this.paused = true;
    this.stopSpeed(false);
    this.stopProof(false);
    if (this.conductor) this.apply(this.conductor.pause(mono()));
    this.log?.add("note", { action: "pause" });
  }
  resume(): void {
    this.paused = false;
    // The rounds left were re-timed: the wrap-up heads-up comes again at the new end.
    this.headsUpFor = -1;
    this.windingDown = false;
    if (this.conductor) this.apply(this.conductor.resume(mono()));
    this.log?.add("note", { action: "resume" });
  }
  skip(): void {
    if (this.conductor) this.apply(this.conductor.skip(mono()));
    this.log?.add("note", { action: "skip" });
  }
  end(): void {
    if (!this.conductor) return;
    this.log?.add("note", { action: "end" });
    const fx = this.conductor.endNow(mono());
    this.apply(fx);
    if (this.snap.stage === "preflight" || this.snap.stage === "countdown") void this.teardown();
  }

  private makeVoice(settings: SessionSettings): QueuedVoice {
    let self: QueuedVoice | null = null;
    const current = () => self !== null && self === this.voice;
    const handlers: VoiceAdapterHandlers = {
      onRemoteStream: (s) => current() && this.engine?.connectAiStream(s),
      onReady: (r) => {
        if (!current() || !self) return;
        this.log?.add("voice_connected", { model: settings.voiceModel, createMs: r.createMs, connectMs: Math.round(r.connectMs), gen: this.voiceGen });
        // Mute first, then whatever the rounds asked for while it connected.
        self.inner.setInputMuted(this.voiceMuted);
        self.markReady();
        this.applyDuck();
        this.set({ voiceReady: true });
      },
      // The user's words stay on this device (rule 4); only word counts feed scoring.
      onTranscript: (who, text) => {
        if (who === "user" && text.trim()) this.log?.add("user_transcript", { text });
        // The partner's words are never stored: only how many, and whether it asked something
        // (that is what tells "mm-hm" from a short question).
        if (who === "ai" && text.trim()) {
          const said = { words: (text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length, q: text.includes("?") };
          this.log?.add("ai_transcript", said);
          this.aiSaid = [...this.aiSaid.slice(-59), { t: mono(), ...said }];
        }
        // Captions are shown, never stored: the partner's words for this turn only.
        if (who === "ai" && settings.captions && text) {
          if (this.captionStale) this.aiText = "";
          this.captionStale = false;
          this.aiText = (this.aiText + text).slice(-CAPTION_CHARS);
          this.set({ caption: this.aiText.trim() });
        }
      },
      onWarning: (msg, code) => {
        this.log?.add("error", { code: code ?? null });
        if (code === "autoplay") this.set({ notice: "Tap the screen to let the voice play." });
        else if (code === "budget_turn") this.flashNotice(msg);
      },
      onRawEvent: (e) => {
        if (e.type === "session.delegation.created" || e.type === "session.paused" || e.type === "session.resumed" || e.type === "info") {
          this.log?.add("server_event", { type: e.type });
        }
      },
      onClosed: (r) => {
        this.log?.add("voice_closed", { reason: r.reason, usageSeconds: r.usageSeconds });
        // We let go of a voice before closing it, so a close on the current one wasn't ours:
        // the connection dropped, the server's deadline came, or the session expired or was stopped.
        if (current()) this.voiceDropped(r.reason);
      },
    };
    const inner =
      settings.voiceModel === "mock"
        ? new MockAdapter(handlers, () => this.engine?.speech.isSpeaking() ?? false)
        : settings.voiceModel === "gpt-realtime-2.1"
          ? new RealtimeAdapter(handlers)
          : settings.voiceModel === "budget"
            ? new BudgetAdapter(handlers, () => this.engine?.speech.isSpeaking() ?? false, () => this.engine!.ctx)
            : new LiveAdapter(handlers);
    self = new QueuedVoice(inner);
    return self;
  }

  /** A flashed notice clears itself; a lasting one (a lost voice) stays. */
  private flashNotice(text: string, sec = 9): void {
    this.set({ notice: text });
    setTimeout(() => this.snap.notice === text && this.set({ notice: null }), sec * 1000);
  }

  /**
   * The current voice ended without our asking. It is gone: the closing line
   * will come from the recorded clip. During a session, try to bring it back,
   * at most twice; after that, say so plainly and carry on (the clock still
   * runs and the warm-up still ends on time).
   */
  private voiceDropped(reason: string): void {
    this.voice = null;
    this.stopLiveClock();
    this.set({ voiceReady: false, caption: null });
    if (this.snap.stage !== "session" || this.disposed || this.liveCapped) return;
    if (reason === "content") return void this.set({ notice: VOICE_LOST });
    void this.reconnect();
  }

  private async connectVoice(): Promise<boolean> {
    const settings = this.snap.settings!;
    if (this.liveCapped) return false;
    const v = this.makeVoice(settings);
    this.voice = v;
    this.voiceGen++;
    // Only the live models bill by the minute; the test voice and budget mode don't.
    if (settings.voiceModel === "gpt-live-1.1" || settings.voiceModel === "gpt-realtime-2.1") this.liveSince ??= mono();
    // A voice that joins mid-session (after the Speed round or a long pause) starts with no memory.
    const background = voiceBackground(this.bank?.context ?? "", this.voiceGen > 1);
    if (background) v.addContext(background);
    try {
      // A connection that hasn't come up in 15 seconds isn't going to.
      let timer: ReturnType<typeof setTimeout> | undefined;
      const slow = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error("it took too long")), CONNECT_TIMEOUT_SEC * 1000)));
      await Promise.race([v.connect(this.mic!, { voice: settings.voice, purpose: "session" }), slow]).finally(() => clearTimeout(timer));
      return true;
    } catch (err) {
      if (v !== this.voice) return false; // released while connecting
      const msg = err instanceof Error ? err.message : String(err);
      this.voice = null;
      this.stopLiveClock();
      void v.close(300).catch(() => undefined);
      // A limit message from the server already says what happened, in plain words.
      this.set({ voiceReady: false, notice: /limit|demo|Too many|busy|off on this server/i.test(msg) ? msg : `Couldn't connect the voice: ${msg}` });
      this.log?.add("error", { code: "connect_failed" });
      return false;
    }
  }

  /** Let the voice go for now (Speed round, long pause): a muted session still bills. */
  private stopLiveClock(): void {
    if (this.liveSince === null) return;
    this.liveSec += mono() - this.liveSince;
    this.liveSince = null;
  }

  private releaseVoice(): void {
    const v = this.voice;
    this.voice = null;
    this.stopLiveClock();
    this.set({ voiceReady: false, caption: null });
    if (!v) return;
    v.fadeOut(0.25);
    setTimeout(() => void v.close(2000), 300);
  }

  /** Bring a dropped voice back, mid-session: at most MAX_RECONNECTS times. */
  private async reconnect(): Promise<void> {
    if (this.reconnecting || !this.conductor) return;
    if (this.reconnects >= MAX_RECONNECTS) return void this.set({ notice: VOICE_LOST, voiceReady: false });
    this.reconnecting = true;
    this.reconnects++;
    this.set({ notice: "Your partner dropped out. Reconnecting…", voiceReady: false });
    const ok = await this.connectVoice();
    this.reconnecting = false;
    if (!ok) return void this.set({ notice: VOICE_LOST });
    const v = this.conductor.view(mono(), Date.now());
    // Pick the round up again if it is a spoken one; during drills the voice just waits.
    if (v.round && !isByCode(v.round.id) && this.snap.settings && !this.paused) this.instructRound(v.round.id, { first: false, resumed: true });
    this.set({ notice: null });
  }

  private setVoiceMuted(muted: boolean): void {
    this.voiceMuted = muted;
    this.voice?.setInputMuted(muted);
  }

  /**
   * Shortly before a spoken round ends, a silent heads-up: finish the exchange
   * and hand over in a sentence, rather than be cut off by the next round.
   */
  private handOver(now: number): void {
    const c = this.conductor;
    if (!c || c.phase !== "round" || this.paused || this.headsUpFor === c.index) return;
    const r = c.schedule[c.index];
    const next = c.schedule[c.index + 1];
    if (!r || !next || isByCode(r.id) || !this.voice?.isReady) return;
    const left = r.end - now;
    if (left > HANDOVER_SEC || left < 2) return;
    this.headsUpFor = c.index;
    this.handoverAt = now;
    if (r.id === "game") this.windingDown = true;
    this.voice.addContext(roundEnding(next.id));
    this.log?.add("note", { handover: r.id, next: next.id });
  }

  /**
   * After the heads-up, once the voice has wrapped up and both are quiet, the next
   * round starts now instead of after a silence (lib/session/wind-down.ts).
   */
  private advanceIfDone(now: number, userSpeaking: boolean, aiSpeaking: boolean): void {
    const c = this.conductor;
    if (!c || c.phase !== "round" || this.paused || this.headsUpFor !== c.index || this.handoverAt === null) return;
    const { lastStart, lastEnd } = this.ai;
    const aiAsked = lastStart !== null && this.aiSaid.some((w) => w.q && w.t >= lastStart - 0.5);
    if (!exchangeDone({ now, handoverAt: this.handoverAt, userSpeaking, aiSpeaking, userLastAt: this.userHeardAt, userFrom: this.userFrom, aiStart: lastStart, aiEnd: lastEnd, aiAsked })) return;
    const r = c.schedule[c.index];
    const next = c.schedule[c.index + 1];
    const effects = c.advance(now);
    if (!effects.length) return;
    this.log?.add("note", { advance: r.id, next: next?.id ?? null });
    this.apply(effects);
  }

  /** A round's instructions to the voice. Game speed is driven by its own engine. */
  private instructRound(id: RoundId, o: { first: boolean; resumed?: boolean }): void {
    const settings = this.snap.settings;
    if (!settings) return;
    if (id === "game") {
      if (o.resumed && this.game) this.runGame(this.game.resume(mono()));
      else this.startGame();
      return;
    }
    // A fresh voice after a pause doesn't know the round: give it the whole round again.
    const fresh = o.resumed && this.voiceGen !== this.roundVoiceGen;
    const text = fresh
      ? `The user is back after a short pause. ${roundInstruction(settings.mode, id, { first: false, keyPoints: settings.keyPoints })}`
      : roundInstruction(settings.mode, id, { first: o.first, resumed: o.resumed, keyPoints: settings.keyPoints });
    this.roundVoiceGen = this.voiceGen;
    this.voice?.instruct(text, { speak: true });
  }

  private startGame(): void {
    const settings = this.snap.settings!;
    if (!this.bank) {
      this.bank = builtinBank(settings.mode);
      if (hasMaterial(settings.material)) this.log?.add("error", { code: "plan_not_ready" });
    }
    // Say so when the questions aren't from their material after all.
    if (hasMaterial(settings.material) && this.bank.source !== "material") this.flashNotice("Your material couldn't be read in time, so these are general questions.", 12);
    const window = openerWindow(settings.mode, settings.presentationTargetSec);
    this.game = new GameSpeed({
      mode: settings.mode,
      bank: this.bank,
      thresholds: this.thresholds,
      sharpSec: this.sharpSec,
      openerWindow: window,
    });
    this.roundVoiceGen = this.voiceGen;
    this.windingDown = false;
    this.runGame(this.game.start(mono()));
  }

  private runGame(steps: GameStep[]): void {
    const settings = this.snap.settings;
    if (!settings) return;
    for (const st of steps) {
      switch (st.type) {
        case "ask":
          this.gameAskHeard = false;
          this.gameAskAt = mono();
          this.voice?.instruct(gameStart(settings.mode, st.prompt, { resumed: st.resumed, carryOn: st.carryOn }), { speak: true });
          const win = st.prompt.kind === "opener" ? openerWindow(settings.mode, settings.presentationTargetSec) : null;
          // Back from a pause mid-opening: the same opening goes on, and the welcome-back isn't its end.
          if (win && st.carryOn && this.opener.armed) this.opener.carryOn();
          else if (win) this.opener.arm();
          this.roundVoiceGen = this.voiceGen;
          this.captionNext = null;
          this.set({ prompt: st.prompt });
          // The opening's target window as numbers, so an exported session can be checked against it.
          this.log?.add("game", { step: "ask", kind: st.prompt.kind, level: st.prompt.level, text: st.prompt.text, ...(st.carryOn ? { carryOn: true } : {}), ...(win ? { openerMin: win[0], openerMax: win[1] } : {}) });
          break;
        case "queue":
          // The round is about to end: no new question, so it ends on a finished answer.
          if (this.windingDown) break;
          this.voice?.addContext(gameNext(st.prompt, !!st.replace, { afterOpening: this.game?.answeringOpener ?? false }));
          this.captionNext = st.prompt;
          this.log?.add("game", { step: "queue", kind: st.prompt.kind, level: st.prompt.level, text: st.prompt.text, replace: !!st.replace });
          break;
        case "nudge":
          // In the round's last seconds the voice is wrapping up: no new question on top of that.
          if (this.windingDown) break;
          this.voice?.instruct(gameNudge(st.prompt), { speak: true });
          this.captionNext = st.prompt;
          this.log?.add("game", { step: "nudge", level: st.prompt?.level ?? null, text: st.prompt?.text ?? null });
          break;
        case "move_on":
          // The round is about to end and the voice is already wrapping up: no cut-in on top of that.
          if (this.windingDown) break;
          // A cut-in speaks now (never on an opening); otherwise it's silent context for the next pause
          // (instructions.append can interrupt, and they're mid-answer).
          if (st.cutIn) {
            this.voice?.instruct(gameMoveOn(true), { speak: true });
            // While it lands, the user is still finishing a word or two: that isn't a barge-in to silence it for.
            this.cutInAt = mono();
          } else this.voice?.addContext(gameMoveOn(false, { opener: this.game?.answeringOpener ?? false, mode: settings.mode }));
          this.log?.add("game", { step: "move_on", cutIn: st.cutIn });
          break;
        case "offer_end":
          // Silent context: they are mid-answer; the voice offers when they finish.
          this.voice?.addContext(GAME_OFFER_END);
          this.set({ offerEnd: true });
          this.log?.add("game", { step: "offer_end" });
          break;
        case "level":
          this.log?.add("game", { step: "level", from: st.from, to: st.to, why: st.why });
          break;
      }
    }
  }

  /** A pre-rendered line (public/audio/prompts) through the drill bus, so the analyzer hears it as the AI. */
  private async playLine(id: string): Promise<void> {
    const engine = this.engine;
    if (!engine || !this.drillBus) return;
    try {
      const buf = await fetch(`/audio/prompts/${id}.mp3`)
        .then((r) => r.arrayBuffer())
        .then((b) => engine.ctx.decodeAudioData(b));
      const src = engine.ctx.createBufferSource();
      src.buffer = buf;
      src.connect(this.drillBus);
      src.start();
    } catch {
      /* the line is on screen too */
    }
  }

  /** Game speed is over (next round, closing): time the opener with what we have. */
  private endGame(): void {
    if (!this.game) return;
    this.game = null;
    const s = this.engine ? this.opener.flush(this.engine.now()) : null;
    if (s !== null) this.logOpener(s);
    this.captionNext = null;
    this.set({ prompt: null, offerEnd: false });
  }

  private logOpener(seconds: number): void {
    const settings = this.snap.settings;
    if (!settings) return;
    const window = openerWindow(settings.mode, settings.presentationTargetSec);
    const span = this.opener.span;
    this.log?.add("opener", { seconds: +seconds.toFixed(2), window, ...(span ? { startAt: +span.start.toFixed(3), endAt: +span.end.toFixed(3) } : {}) });
  }

  /** The user took the early-end offer. */
  wrapUp(): void {
    if (!this.conductor) return;
    this.log?.add("note", { action: "wrap_up" });
    this.apply(this.conductor.wrapUp(mono()));
  }

  private apply(effects: Effect[]): void {
    const settings = this.snap.settings;
    for (const e of effects) {
      switch (e.type) {
        case "connect_voice":
          void this.connectVoice();
          break;
        case "release_voice":
          this.releaseVoice();
          break;
        case "set_voice_input":
          this.setVoiceMuted(e.muted);
          break;
        case "start_round": {
          if (e.first) this.roundsStartWall = Date.now();
          if (!e.resumed) this.roundsRun.push(e.round.id);
          this.log?.add("note", { round: e.round.id, index: e.index, plannedSec: Math.round(e.round.end - e.round.start), resumed: !!e.resumed });
          if (e.round.id !== "game" || !e.resumed) this.endGame();
          if (isCheck(e.round.id)) {
            this.stopSpeed(false);
            this.startProof(e.round, e.round.id === "check1" ? "before" : "after");
          } else if (e.round.id === "rest") {
            this.stopProof(false);
            void this.playLine(PROOF_LINES.rest.id);
          } else if (e.round.id === "speed") {
            this.stopProof(false);
            this.startSpeed(e.round, !!e.resumed);
          } else {
            this.stopProof(true);
            this.stopSpeed(true);
            this.instructRound(e.round.id, { first: e.first, resumed: e.resumed });
          }
          this.set({ stage: "session" });
          break;
        }
        case "chime":
          chime(e.kind);
          break;
        case "duck_ai":
          this.duck.pause = e.on;
          this.applyDuck();
          break;
        case "say_closing":
          this.endGame();
          if (settings) {
            this.stopSpeed(false);
            this.stopProof(false);
            // No live voice (an extra speed round, or it dropped): the same line, pre-recorded.
            // Budget mode uses the clip too: no wait for text-to-speech at the one moment that must be on time.
            if (this.voice?.isReady && settings.voiceModel !== "budget") this.voice.sayExactly(CLOSING_LINES[settings.mode]);
            else void this.playLine(`line-closing-${settings.mode}`);
            this.set({ stage: "closing", closingLine: CLOSING_LINES[settings.mode] });
          }
          this.log?.add("note", { closing: true, voice: !!this.voice?.isReady });
          break;
        case "close": {
          this.stopSpeed(false);
          this.stopProof(false);
          this.stopLiveClock();
          const v = this.voice;
          if (e.fade) v?.fadeOut(0.8);
          setTimeout(() => void v?.close(2000), e.fade ? 900 : 0);
          break;
        }
        case "finished":
          this.finish(e);
          break;
      }
    }
  }

  private applyDuck(): void {
    this.voice?.duck(this.duck.pause || this.duck.barge || this.duck.drill);
  }

  /** The Speed round runs by code: the live voice is muted and silenced meanwhile. */
  private startSpeed(round: ScheduledRound, resumed: boolean): void {
    const engine = this.engine;
    if (!engine || !this.mic || !this.drillBus) return;
    this.stopSpeed(false);
    this.setVoiceMuted(true);
    this.duck.drill = true;
    this.applyDuck();
    const sr: SpeedRound = new SpeedRound({
      ctx: engine.ctx,
      outputs: [this.drillBus],
      mic: this.mic,
      now: mono,
      userSpeaking: () => engine.speech.isSpeaking(),
      // A stopped round can still report "done" as it unwinds: ignore it.
      onState: (speed) => this.speedRound === sr && this.set({ speed }),
      onLog: (type, data) => this.log?.add(type, data),
      onSprint: (r) => {
        this.sprints.push({ category: r.category, count: r.count, durationSec: r.durationSec });
        this.set({ lastSprint: { category: r.category, count: r.count } });
      },
      api: speedApi,
      seed: Math.floor(Date.now() / 1000),
    });
    this.speedRound = sr;
    const length = round.end - round.start;
    void sr.run(round.end, { sprints: length >= 150 ? 2 : 1, switchOnly: resumed });
  }

  /** Proof mode's number check: run by code, like the Speed round. The live voice has no part in it. */
  private startProof(round: ScheduledRound, which: "before" | "after"): void {
    const engine = this.engine;
    const c = this.conductor;
    if (!engine || !this.mic || !this.drillBus || !c) return;
    this.stopProof(false);
    this.setVoiceMuted(true);
    this.duck.drill = true;
    this.applyDuck();
    const clips = new ClipPlayer(engine.ctx, [this.drillBus]);
    // The last check leaves room for the closing line; both checks get the same working time.
    const last = c.schedule[c.schedule.length - 1] === round && !this.snap.settings?.rest;
    const deadline = round.end - (last ? CLOSING_LEAD_SEC + 1 : 1.5);
    const runner: ProofRunner = new ProofRunner(
      {
        now: mono,
        play: (id) => clips.play(id),
        playSequence: (ids, gap) => clips.playSequence(ids, gap),
        record: (maxSec) => this.recordAnswer(maxSec),
        transcribe: (clip) => speedApi.transcribe(clip, "single digits from zero to nine, said one at a time"),
      },
      {
        which,
        seed: Math.floor(Date.now() / 1000) + (which === "after" ? 7919 : 0),
        onState: (proof) => this.proofRunner === runner && this.set({ proof }),
        onTrial: (t) => this.log?.add("proof_trial", { which, len: t.len, correct: t.correct }),
        // A failed transcription: not the user's miss. Logged as an error, never as a trial.
        onFailed: (t) => this.log?.add("error", { code: "proof_transcribe_failed", which, len: t.len }),
      },
    );
    this.proofRunner = runner;
    this.proofClips = clips;
    void runner.run(deadline).then((r) => {
      if (this.proofRunner !== runner) return;
      this.log?.add("proof_result", { which, span: r.span, trials: r.trials.length, failed: r.failed });
    });
  }

  private stopProof(unmute: boolean): void {
    if (!this.proofRunner) return;
    this.proofRunner.stop();
    this.proofClips?.stop();
    this.proofRunner = null;
    this.proofClips = null;
    if (this.proofRec && this.proofRec.state !== "inactive") this.proofRec.stop();
    this.duck.drill = false;
    this.applyDuck();
    if (unmute && !this.paused) this.setVoiceMuted(false);
    this.set({ proof: null });
  }

  /** Record one spoken answer: it ends about a second after they stop, or when the time is up. */
  private recordAnswer(maxSec: number): Promise<Blob | null> {
    const engine = this.engine;
    const mic = this.mic;
    if (!engine || !mic || typeof MediaRecorder === "undefined") return new Promise((r) => setTimeout(() => r(null), maxSec * 1000));
    const type = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"].find((t) => MediaRecorder.isTypeSupported(t));
    return new Promise((resolve) => {
      let rec: MediaRecorder;
      try {
        rec = new MediaRecorder(mic, type ? { mimeType: type, audioBitsPerSecond: 32000 } : { audioBitsPerSecond: 32000 });
      } catch {
        setTimeout(() => resolve(null), maxSec * 1000);
        return;
      }
      const chunks: Blob[] = [];
      rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      rec.onstop = () => {
        clearInterval(poll);
        if (this.proofRec === rec) this.proofRec = null;
        resolve(chunks.length ? new Blob(chunks, { type: rec.mimeType || type || "audio/webm" }) : null);
      };
      this.proofRec = rec;
      rec.start();
      const t0 = mono();
      let began = false;
      let quietSince: number | null = null;
      const poll = setInterval(() => {
        const t = mono();
        const speaking = engine.speech.isSpeaking();
        if (speaking) {
          began = true;
          quietSince = null;
        } else if (began) quietSince ??= t;
        const finished = began && quietSince !== null && t - quietSince >= 0.9;
        const silent = !began && t - t0 >= 4.5;
        if ((finished || silent || t - t0 >= maxSec) && rec.state !== "inactive") rec.stop();
      }, 50);
    });
  }

  private stopSpeed(unmute: boolean): void {
    if (!this.speedRound) return;
    this.speedRound.stop();
    this.speedRound = null;
    this.duck.drill = false;
    this.applyDuck();
    if (unmute && !this.paused) this.setVoiceMuted(false);
    this.set({ speed: null });
  }

  private onDetector(e: import("@/lib/audio/detectors").DetectorEvent): void {
    if (!this.engine) return;
    // Audio-clock time to session time.
    const toMono = (at: number) => mono() - (this.engine!.now() - at);
    this.log?.add(e.type, undefined, e.at);
    const opener = this.opener.onEvent(e.type, e.at);
    if (opener !== null) this.logOpener(opener);
    if (e.type === "speech_start") this.speechOpen = e.at;
    if (e.type === "speech_end" && this.speechOpen !== null) {
      this.userSpeech = [...this.userSpeech.slice(-11), { start: this.speechOpen, end: e.at }];
      this.speechOpen = null;
    }
    if (e.type === "ai_audio_start") this.aiOpenAt = e.at;
    if (e.type === "ai_audio_end" && this.aiOpenAt !== null) {
      this.lastAiSound = { start: this.aiOpenAt, end: e.at };
      this.aiOpenAt = null;
    }
    if (e.type === "ai_audio_start") this.ai.lastStart = toMono(e.at);
    if (e.type === "ai_audio_end") {
      this.ai.lastEnd = toMono(e.at);
      if (this.duck.barge) {
        this.duck.barge = false;
        this.applyDuck();
      }
    }
    if (e.type === "speech_start") this.captionStale = true;
    if (e.type === "speech_start" && this.snap.stage === "preflight" && !this.snap.heardYou) {
      this.set({ heardYou: true });
      if (this.conductor) this.apply(this.conductor.heardUser());
    }
  }

  private onMeasurement(m: Measurement): void {
    this.measurements.push(m);
    if (m.kind === "response") {
      this.log?.add("response_start", { seconds: m.seconds }, m.onset);
      // In real time (the audio clock can run slow), and carrying on after the voice's "mm-hm" isn't a new answer.
      const { seconds, backchannel, voiceFrom } = readResponse({
        onset: m.onset,
        seconds: m.seconds,
        clock: this.clockSamples,
        userSpeech: this.userSpeech,
        speechOpen: this.speechOpen,
        aiOpenAt: this.aiOpenAt,
        lastAiSound: this.lastAiSound,
        aiSaid: this.aiSaid,
        monoNow: mono(),
        audioNow: this.engine?.now() ?? m.onset,
        inGame: !!this.game,
      });
      if (backchannel) this.log?.add("note", { backchannel: true });
      // Before the voice has asked anything this round (a late answer to the last drill, say), there is nothing to answer yet.
      if (this.game && !this.paused && !backchannel && this.gameAskHeard) this.runGame(this.game.onResponse(seconds, mono(), voiceFrom));
    }
    if (m.kind === "interruption") {
      this.log?.add("interruption", undefined, m.onset);
      this.bargeAt = mono();
    }
    if (m.kind === "yield") this.log?.add("voice_yield", { seconds: m.seconds }, m.aiEnd);
    if (m.kind === "first_sound") this.log?.add("first_sound", { seconds: m.seconds }, m.aiStart);
  }

  /**
   * For the automated speaker (`?robot=1`, tests/robot): where the session is and who is
   * sounding, so it can answer like a person. Labels and booleans only, never words.
   */
  private showRobot(userSpeaking: boolean, aiSpeaking: boolean): void {
    const c = this.conductor;
    const r = c && c.phase === "round" ? c.schedule[c.index] : null;
    (window as unknown as { __vocalWarmupLive?: unknown }).__vocalWarmupLive = {
      stage: this.snap.stage,
      heardYou: this.snap.heardYou,
      round: r?.id ?? null,
      aiSpeaking,
      userSpeaking,
      speed: this.snap.speed?.kind ?? null,
      prompt: this.snap.prompt?.kind ?? null,
    };
  }

  private tick(): void {
    if (!this.conductor || !this.engine || this.disposed) return;
    const now = mono();
    const userSpeaking = this.engine.speech.isSpeaking();
    const aiSpeaking = this.engine.ai.isSpeaking();
    if (ROBOT) this.showRobot(userSpeaking, aiSpeaking);
    // The user has clearly cut in: stop the voice on this device right away.
    const barge = { now, bargeAt: this.bargeAt, userSpeaking, aiSpeaking, cutInAt: this.cutInAt };
    if (bargeDue(barge)) {
      // Not while a cut-in we asked for is landing (lib/session/barge.ts).
      if (shouldDuck(barge) && this.snap.stage === "session") {
        this.duck.barge = true;
        this.bargeDuckAt = now;
        this.applyDuck();
        this.log?.add("note", { bargeInDuck: true });
      }
      this.bargeAt = null;
    }
    // If the voice is still talking a moment later, it didn't take that as an interruption
    // (an "mm-hm" from the user, a cough): let it be heard again rather than hide the rest of its sentence.
    if (this.duck.barge && now - this.bargeDuckAt > BARGE_RELEASE_SEC && aiSpeaking) {
      this.duck.barge = false;
      this.applyDuck();
    }
    if (userSpeaking) {
      // Speech that starts after the voice's last sound begins a new reply; speech since then keeps it.
      const lastEnd = this.ai.lastEnd;
      if (!this.userWasSpeaking && !(this.userFrom !== null && lastEnd !== null && this.userFrom >= lastEnd)) this.userFrom = now;
      this.userHeardAt = now;
    }
    this.userWasSpeaking = userSpeaking;
    this.apply(this.conductor.tick({ mono: now, wallMs: Date.now(), userSpeaking, ai: { speaking: aiSpeaking, ...this.ai } }));
    if (this.disposed) return;
    this.handOver(now);
    this.advanceIfDone(now, userSpeaking, aiSpeaking);
    // A hard cap on live-voice minutes in one session. The rounds carry on without it.
    if (this.liveSince !== null && this.liveSec + (now - this.liveSince) > SESSION_LIVE_CAP_SEC) {
      this.liveCapped = true;
      this.log?.add("note", { liveCap: true });
      this.releaseVoice();
      this.set({ notice: "The live voice has reached its limit for one session. The rest runs without it." });
    }
    // A real turn by the voice (a second of speech, not an "mm-hm"): it has asked, and the question on screen moves on.
    if (this.game && aiSpeaking && this.ai.lastStart !== null && now - Math.max(this.ai.lastStart, this.gameAskAt) >= 1.0) {
      this.gameAskHeard = true;
      if (this.captionNext) {
        this.set({ prompt: this.captionNext });
        this.captionNext = null;
      }
    }
    if (this.game && !this.paused) {
      const c = this.conductor;
      const first = c.schedule[0];
      const progress = first ? (now - first.start) / Math.max(1, c.endAt - first.start) : 0;
      const r = c.schedule[c.index];
      const roundProgress = r && r.id === "game" ? (now - r.start) / Math.max(1, r.end - r.start) : 0;
      const roundLeftSec = r && r.id === "game" ? r.end - now : undefined;
      this.runGame(this.game.tick({ now, userSpeaking, aiSpeaking, aiLastEnd: this.ai.lastEnd, progress, roundProgress, roundLeftSec }));
    }
    // The dial moves only when a new answer is measured.
    const responses = this.measurements.filter((m) => m.kind === "response").length;
    let dial = this.snap.dial;
    if (responses !== this.responsesSeen && this.log) {
      this.responsesSeen = responses;
      dial = dialValue(answersFromLog(this.log.events, this.thresholds), this.thresholds);
    }
    this.set({
      micLevel: this.level,
      aiLevel: this.aiLvl,
      userSpeaking,
      aiSpeaking,
      dial,
      view: this.conductor.view(now, Date.now()),
    });
  }

  private finish(e: Extract<Effect, { type: "finished" }>): void {
    const c = this.conductor!;
    const settings = this.snap.settings!;
    this.stopLiveClock();
    const liveSec = Math.round(this.liveSec);
    const plannedSec = c.plan?.totalSec ?? 0;
    const ranSec = this.roundsStartWall ? (e.wallMs - this.roundsStartWall) / 1000 : 0;
    const pick = (k: Measurement["kind"]) => this.measurements.filter((m) => m.kind === k).map((m) => ("seconds" in m ? +m.seconds.toFixed(3) : 0));
    this.log?.add("note", { finished: e.reason, plannedSec, ranSec: +ranSec.toFixed(2) });
    const log = this.log?.events ?? [];
    const scorecard = scoreSession(scoreInputFromLog(c.opts.mode, log, this.thresholds));
    const saveIt = !!this.roundsStartWall && c.plan?.kind !== "extra";
    const sessionId = saveIt ? `s-${this.roundsStartWall}` : null;
    const results: SessionResults = {
      mode: c.opts.mode,
      planKind: c.plan?.kind ?? "none",
      plannedSec,
      ranSec,
      offsetSec: ranSec - plannedSec,
      beforeEventSec: c.opts.eventStartsAtMs === null ? null : (c.opts.eventStartsAtMs - e.wallMs) / 1000,
      reason: e.reason,
      roundsRun: this.roundsRun,
      responseStarts: pick("response"),
      firstWords: pick("first_words"),
      interruptions: this.measurements.filter((m) => m.kind === "interruption").length,
      yieldSec: pick("yield"),
      startedAtMs: this.roundsStartWall,
      endedAtMs: e.wallMs,
      log,
      scorecard,
      sprints: [...this.sprints],
      thresholds: this.thresholds,
      bests: { warmup: null, count: 0 },
      eventStartsAtMs: c.opts.eventStartsAtMs,
      keyPoints: (settings.keyPoints ?? []).map((point) => ({ point, said: null })),
      bankSource: this.bank?.source ?? null,
      liveSec,
      proof: proofFromLog(log),
      kind: c.plan?.kind === "rest" ? "rest" : "warmup",
      sessionId,
    };
    this.set({ stage: "summary", results, view: c.view(mono(), Date.now()) });
    // For the end-to-end checks: numbers only, never transcripts or material.
    const g = log.filter((x) => x.type === "game");
    const gameSummary = {
      asks: g.filter((x) => x.data?.step === "ask").length,
      queued: g.filter((x) => x.data?.step === "queue").length,
      followUps: g.filter((x) => x.data?.step === "queue" && x.data?.kind === "follow_up").length,
      nudges: g.filter((x) => x.data?.step === "nudge").length,
      moveOns: g.filter((x) => x.data?.step === "move_on").length,
      offers: g.filter((x) => x.data?.step === "offer_end").length,
      levels: g.filter((x) => x.data?.step === "level").map((x) => x.data!.to as number),
      opener: (log.find((x) => x.type === "opener")?.data?.seconds as number | undefined) ?? null,
      voiceConnections: log.filter((x) => x.type === "voice_connected").length,
      userTurnsHeard: log.filter((x) => x.type === "user_transcript").length,
      proofTrials: log.filter((x) => x.type === "proof_trial").length,
      partnerTurns: log.filter((x) => x.type === "ai_audio_start").length,
      closingByClip: log.some((x) => x.type === "note" && x.data?.closing === true && x.data?.voice === false),
      // Round changes and wrap-up heads-ups (session seconds), and questions queued after Game speed's heads-up.
      rounds: log.filter((x) => x.type === "note" && typeof x.data?.round === "string").map((x) => ({ round: x.data!.round as string, t: +(x.t / 1000).toFixed(1) })),
      handovers: log.filter((x) => x.type === "note" && x.data?.handover).map((x) => ({ from: x.data!.handover as string, next: x.data!.next as string, t: +(x.t / 1000).toFixed(1) })),
      // Game speed's prompts as level and time only (no text): for checking the build-up and the landing.
      prompts: g.filter((x) => x.data?.step === "ask" || x.data?.step === "queue").map((x) => ({ t: +(x.t / 1000).toFixed(1), kind: x.data!.kind as string, level: x.data!.level as number })),
      landed: g.some((x) => x.data?.step === "level" && x.data?.why === "land"),
      // Audio seconds per real second over the session (1 when the audio clock keeps time).
      clockRate: (() => {
        const r = clockFromLog(log)?.rate;
        return r === null || r === undefined ? null : +r.toFixed(3);
      })(),
      queuedAfterHandover: (() => {
        const h = log.find((x) => x.type === "note" && x.data?.handover === "game");
        return h ? g.filter((x) => x.data?.step === "queue" && x.t > h.t).length : null;
      })(),
    };
    (window as unknown as { __vocalWarmupResults?: unknown }).__vocalWarmupResults = { ...results, log: undefined, keyPoints: results.keyPoints.length, gameSummary };
    chime("end");
    void this.teardown();
    // Key points: did each come up in Lock in? A yes/no per point from the check model.
    const keyPoints = this.checkKeyPoints(settings.keyPoints ?? [], log);
    // Keep it on this device straight away (History and "Download my numbers" can be opened at once,
    // and the tab closed), then refresh bests. The key-point ticks are filled in on the same record
    // when the check answers; a session deleted by then isn't brought back.
    if (sessionId) {
      const saved = saveSession({
        id: sessionId,
        v: SCORE_VERSION,
        mode: c.opts.mode,
        lengthMin: settings.lengthMin,
        startedAt: this.roundsStartWall,
        endedAt: e.wallMs,
        plannedSec,
        ranSec,
        reason: e.reason,
        scorecard,
        thresholds: this.thresholds,
        sprints: [...this.sprints],
        log,
        keyPoints: results.keyPoints,
        liveSec,
        voiceModel: settings.voiceModel,
        kind: results.kind,
        proof: results.proof,
        eventStartsAtMs: c.opts.eventStartsAtMs,
      }).then(
        () => true,
        () => false,
      );
      void saved
        .then(async (ok) => {
          if (!ok) return;
          // The best before this session, so "a new personal best" means beating an earlier one.
          // A score still saved for later doesn't count, or the best line would give it away.
          const bests = await bestsFor(c.opts.mode, sessionId, visibleNow(loadSettings().hideScore));
          if (this.snap.results?.sessionId === sessionId) this.set({ results: { ...this.snap.results, bests } });
        })
        .catch(() => undefined);
      void Promise.all([saved, keyPoints])
        .then(([ok, kp]) => (ok && kp.some((k) => k.said !== null) ? updateSession(sessionId, { keyPoints: kp, log: [...log] }) : false))
        .catch(() => undefined);
    }
  }

  private async checkKeyPoints(points: string[], log: LogEvent[]): Promise<KeyPointResult[]> {
    const unknown = points.map((point) => ({ point, said: null }));
    const transcript = lockInTranscript(log);
    if (!points.length || !transcript) return unknown;
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 12_000);
      const r = await fetch("/api/check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "points", points, transcript: transcript.slice(0, 8000) }),
        signal: ctrl.signal,
      });
      clearTimeout(timer);
      const j = (await r.json()) as { results?: { point: string; said: boolean }[] };
      if (!r.ok || !j.results) return unknown;
      const kp = points.map((point, i) => ({ point, said: j.results![i]?.point === point ? j.results![i].said : (j.results!.find((x) => x.point === point)?.said ?? null) }));
      this.log?.add("key_points", { said: kp.map((k) => k.said) });
      if (this.snap.results) this.set({ results: { ...this.snap.results, keyPoints: kp } });
      return kp;
    } catch {
      return unknown;
    }
  }

  private fail(message: string): void {
    this.set({ stage: "error", notice: message });
    void this.teardown();
  }

  private async holdScreenAwake(): Promise<void> {
    try {
      const nav = navigator as Navigator & { wakeLock?: { request: (t: "screen") => Promise<{ release: () => Promise<void> }> } };
      this.wakeLock = (await nav.wakeLock?.request("screen")) ?? null;
    } catch {
      this.wakeLock = null;
    }
  }

  private onPageHide = (): void => {
    void this.voice?.close(0).catch(() => undefined);
  };

  private async teardown(): Promise<void> {
    if (typeof window !== "undefined") window.removeEventListener("pagehide", this.onPageHide);
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.wakeLock?.release().catch(() => undefined);
    this.wakeLock = null;
    setTimeout(async () => {
      this.mic?.getTracks().forEach((t) => t.stop());
      await this.engine?.close();
      await this.engine?.ctx?.close().catch(() => undefined);
    }, 2500);
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    await this.voice?.close(300).catch(() => undefined);
    await this.teardown();
  }
}
