import { builtinBank, generalBank } from "@/content/game";
import { LINES, PROOF_LINES } from "@/content/drills";
import { CLOSING_LINES, GAME_OFFER_END, gameMoveOn, gameNext, gameNudge, gamePickUp, gameStart, eagernessFor, roundEnding, roundInstruction, voiceBackground, type Hold } from "@/content/rounds";
import { AudioEngine } from "@/lib/audio/engine";
import { toDb } from "@/lib/audio/detectors";
import type { Measurement } from "@/lib/audio/turns";
import { ClipPlayer } from "@/lib/audio/clips";
import { CLOSING_LEAD_SEC, COUNTDOWN_SEC, Conductor, PREFLIGHT_ALLOWANCE_SEC, type Effect, type ScheduledRound } from "@/lib/conductor/conductor";
import { CLOCK_SAMPLE_SEC, type ClockSample } from "@/lib/audio/clock";
import { joinTranscript, type Span } from "@/lib/scoring/backchannel";
import { isByCode, isCheck, lessThan, planHeading, planSession, sameRounds, type LengthMin, type SessionPlan, type Mode, type RoundId } from "@/lib/conductor/plan";
import { ProofRunner, type ProofState } from "@/lib/proof/runner";
import { SpeedRound, speedApi, type SpeedState } from "@/lib/drills/speed-round";
import { openerWindow } from "@/lib/drills/opener";
import { pointsSaid, type KeyPointsCheck } from "@/lib/drills/points";
import { GameSpeed, type GameStep, type Prompt } from "@/lib/game/game-speed";
import { getBank, hasMaterial } from "@/lib/plan/client";
import { SET_LABEL, readCue, situationOf, type Cue, type QuestionSet } from "@/lib/plan/cue";
import type { QuestionBank } from "@/lib/plan/types";
import { clockFromLog, answersFromLog, lockInTranscript, openerFromLog, proofFromLog, scoreInputFromLog } from "@/lib/scoring/from-log";
import { SCORE_VERSION, DEFAULT_THRESHOLDS, dialValue, scoreSession, type Scorecard, type Sprint, type Thresholds } from "@/lib/scoring/score";
import { bestsFor, saveSession, sessionCount, thresholdsFor, updateSession, visibleNow } from "@/lib/store/db";
import { EventLog, type LogEvent } from "@/lib/events/log";
import { SESSION_LIVE_CAP_SEC, loadSettings } from "@/lib/settings";
import { BARGE_RELEASE_SEC, bargeDue, shouldDuck } from "@/lib/session/barge";
import { readResponse, type AiWords } from "@/lib/session/respond";
import { endsReady, exchangeDone, leftUnanswered, lockInDone, readyTurnEnded } from "@/lib/session/wind-down";
import { MIC_MESSAGES, micErrorKind, type MicErrorKind } from "@/lib/session/mic";
import { chime as playChime, unlockChimes } from "@/lib/sound/chime";
import { BudgetAdapter } from "@/lib/voice/budget-adapter";
import { LiveAdapter } from "@/lib/voice/live-adapter";
import { MockAdapter } from "@/lib/voice/mock-adapter";
import { RealtimeAdapter } from "@/lib/voice/realtime-adapter";
import { QueuedVoice } from "@/lib/voice/queued";
import type { Eagerness, VoiceAdapterHandlers, VoiceModelId } from "@/lib/voice/types";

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
  /** One reply timing for every voice connection (a test override, `?eagerness=`); otherwise by round. */
  eagerness?: Eagerness;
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
  /** Where the check of the key points stands: a failed or missing check is never "not heard". */
  keyPointsCheck: KeyPointsCheck;
  /** Where Game speed's questions came from. */
  bankSource: QuestionBank["source"] | null;
  /** Seconds of live voice used (0 for the test voice). */
  liveSec: number;
  /** Proof mode: the longest string said backwards before and after (null when off). */
  proof: { before: number | null; after: number | null } | null;
  kind: "warmup" | "rest";
  /** The id it is saved under on this device, or null when it isn't saved (an extra round, or no round ran). */
  sessionId: string | null;
  /** Whether it reached this device's storage: the screen never says "saved" for one that wasn't. */
  saveState: "saving" | "saved" | "failed" | "none";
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
  /** The voice dropped out for good, or reached its limit: the rest runs without it. */
  voiceGone: boolean;
  /** Proof mode: where the number check is (listen, answer…). Never a result. */
  proof: ProofState | null;
  /** Why the microphone can't be used (the screen offers "Retry microphone"), or null. */
  micError: MicErrorKind | null;
  /** The voice couldn't connect: "retry" (worth another go) or "limit" (another go would fail the same way). */
  voiceError: "retry" | "limit" | null;
  /** The mic check sat idle and the voice was let go; "I'm ready" brings it back. */
  voiceIdle: boolean;
  /** The browser wouldn't play the partner's voice: the screen offers "Enable sound". */
  soundBlocked: boolean;
  /** What would run if the countdown started now ("Your 5-minute warm-up", "Lock in only · 2:00"). */
  planLabel: string | null;
  /** The plan is no longer the one Home showed at Start (the mic check took a while). */
  planChanged: boolean;
  /** Said once when the plan changes, for screen readers: a short plan shrinking by 15 s steps isn't announced. */
  planNotice: string | null;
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
  voiceGone: false,
  proof: null,
  micError: null,
  voiceError: null,
  voiceIdle: false,
  soundBlocked: false,
  planLabel: null,
  planChanged: false,
  planNotice: null,
};

/** The chime, unless the user turned it off in Settings. */
const chime = (kind: Parameters<typeof playChime>[0]) => {
  const { chimes, chimeTone } = loadSettings();
  if (chimes) playChime(kind, chimeTone);
};

/** Captions keep roughly the partner's current sentence or two. */
const CAPTION_CHARS = 220;

/** A voice that isn't ready (connected and its session started) by now has failed. */
const CONNECT_TIMEOUT_SEC = 15;
/** A mic check left this long with the voice connected (billed, though muted) lets the voice go. */
const PREFLIGHT_IDLE_SEC = 90;
/** Server messages that another try right away would only repeat. */
const LIMIT_MESSAGE = /limit|demo|Too many|busy|off on this server/i;
/** How many times a session tries to bring a dropped voice back. */
const MAX_RECONNECTS = 2;
const RECONNECTING = "Your partner dropped out. Reconnecting…";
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
  /** How many warm-ups this device has kept: varies the built-in questions from visit to visit. */
  private visit = 0;
  private game: GameSpeed | null = null;
  /** The queued prompt, shown as the caption once the voice starts speaking it. */
  private captionNext: Prompt | null = null;
  /** The user's own quickest session median, once they have three sessions (for the early-end offer). */
  private sharpSec: number | null = null;
  private mic: MediaStream | null = null;
  private log: EventLog | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private wakeLock: { release: () => Promise<void> } | null = null;
  /** The audio engine stopped by the device (checkAudioRunning). */
  private audioStoppedAt: number | null = null;
  /** Enable sound is showing because the engine stopped (not because autoplay was refused). */
  private engineBlocked = false;
  private audioResumeTriedAt = -Infinity;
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
  /** Cancels a voice connection still in progress (released, dropped, or the session ended). */
  private cancelConnect: (() => void) | null = null;
  /** When the current voice became ready (session seconds). */
  private voiceReadyAt: number | null = null;
  /** The plan as Home showed it at Start, and as it stood at I'm ready. */
  private startPlan: SessionPlan | null = null;
  private readyPlan: SessionPlan | null = null;
  /** The plan screen readers last heard about. */
  private announcedPlan: SessionPlan | null = null;
  private lastPlanCheck = -Infinity;
  private disposed = false;
  /** Counts attempts: anything an older attempt was still waiting for is let go when it arrives. */
  private attempt = 0;
  /** This attempt's audio context, owned from the tap that began it until release. */
  private ctx: AudioContext | null = null;
  /** Timers, listeners and wake lock let go; audio let go (or due shortly after the closing line). */
  private released = false;
  private audioTimer: ReturnType<typeof setTimeout> | null = null;
  private speedRound: SpeedRound | null = null;
  private proofRunner: ProofRunner | null = null;
  private proofClips: ClipPlayer | null = null;
  private proofRec: MediaRecorder | null = null;
  private drillBus: GainNode | null = null;
  /** Bumped at each round start, the closing line and the end: a recorded line loaded for an earlier moment is dropped. */
  private lineGen = 0;
  private thresholds: Thresholds = DEFAULT_THRESHOLDS;
  private responsesSeen = 0;
  private sprints: Sprint[] = [];
  private paused = false;
  /** The round index whose wrap-up heads-up the voice has had (see HANDOVER_SEC). */
  private headsUpFor = -1;
  /** Game speed's last seconds: no new questions, so the round ends on a finished answer. */
  private windingDown = false;
  /** Game speed has begun with the bank it has: a later one is logged, not used. */
  private bankInUse = false;
  /** "These are general questions" has been said this session. */
  private saidGeneral = false;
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
  /** The voice's words since the user last began to speak (never stored): whether its turn ended on "ready". */
  private aiTurnText = "";
  private aiSaidReady = false;
  /** Lock in: when the user first spoke in it, and how long they've spoken (lib/session/wind-down.ts). */
  private lock: { firstAt: number | null; spokeSec: number; lastTick: number | null; readySaid: boolean } = { firstAt: null, spokeSec: 0, lastTick: null, readySaid: false };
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

  /**
   * Undo a dispose that came before anything began: React runs a new component's
   * effects twice in development, so the cleanup disposes a controller that is about to be used.
   */
  attach(): void {
    if (this.snap.stage === "setup") this.disposed = false;
  }

  /** Start the mic check. Call from a tap: it unlocks audio on mobile. */
  async begin(settings: SessionSettings): Promise<void> {
    if (this.disposed) return;
    const attempt = ++this.attempt;
    // Everything below waits on the browser; Back, a closed tab or a new attempt can come first.
    const alive = () => !this.disposed && this.attempt === attempt;
    this.released = false;
    unlockChimes();
    const ctx = new AudioContext({ latencyHint: "interactive" });
    this.ctx = ctx;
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
    void sessionCount()
      .then((n) => (this.visit = n))
      .catch(() => undefined);
    // The question bank: built from the material while the mic check and first rounds run.
    const t0 = performance.now();
    void getBank(settings.mode, settings.material)
      .then((b) => {
        // Game speed has already begun on general questions: they carry on, and the results say what was used.
        if (this.bankInUse) return void this.log?.add("note", { bank: b.source, questions: b.questions.length, ms: Math.round(performance.now() - t0), late: true });
        this.bank = b;
        this.log?.add("note", { bank: b.source, questions: b.questions.length, ms: Math.round(performance.now() - t0) });
        if (this.voice && b.context) this.voice.addContext(voiceBackground(b.context, false));
      })
      .catch(() => {
        this.bank = builtinBank(settings.mode);
        this.log?.add("error", { code: "plan_failed" });
      });
    // The plan Home showed (it allows this long for the mic check), to tell the user if it changes.
    this.startPlan = this.planAt(Date.now() + PREFLIGHT_ALLOWANCE_SEC * 1000);
    this.announcedPlan = this.startPlan;
    this.set({ ...EMPTY, stage: "preflight", settings, voiceNeeded: this.conductor.voiceAtStart, planLabel: this.startPlan && planHeading(this.startPlan) });
    this.log.add("session_start", { mode: settings.mode, lengthMin: settings.lengthMin, voiceModel: settings.voiceModel, hasEventTime: settings.eventStartsAtMs !== null });
    let mic: MediaStream;
    try {
      mic = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
      });
    } catch (err) {
      if (alive()) this.failMic(micErrorKind(err));
      return;
    }
    // Permission came after Back (or a newer attempt): this stream has no session to serve.
    if (!alive()) return stopStream(mic);
    this.mic = mic;
    try {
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
      if (!alive()) return;
      this.engine.connectMic(mic);
      // If the mic stops mid-session (unplugged, Bluetooth dropped), say so: nothing after it can be measured.
      for (const t of mic.getAudioTracks()) t.addEventListener("ended", this.onMicEnded);
      // Drill prompts play to the speakers and into the analyzer's AI input.
      this.drillBus = ctx.createGain();
      this.drillBus.connect(ctx.destination);
      this.engine.connectAiNode(this.drillBus);
    } catch (err) {
      if (!alive()) return;
      this.log?.add("error", { code: "audio_engine_failed", name: err instanceof Error ? err.name : null });
      this.failMic("engine");
      return;
    }
    this.timer = setInterval(() => this.tick(), 100);
    // A closed tab should hang up, not leave the session to time out.
    window.addEventListener("pagehide", this.onPageHide);
    this.apply(this.conductor.beginPreflight(Date.now()));
    // Now that the conductor has looked at the clock: whether a voice joins at this mic check at all
    // (none when nothing spoken fits any more; one after all when proof mode's checks no longer fit).
    this.set({ voiceNeeded: this.conductor.voiceAtStart });
  }

  /** The user is ready: 3, 2, 1. */
  /** The mic check's "Try again": the partner couldn't connect. */
  retryVoice(): void {
    if (this.snap.stage !== "preflight" || this.voice || !this.conductor?.voiceAtStart || this.snap.voiceError === "limit") return;
    this.set({ notice: null, voiceError: null });
    void this.connectVoice();
  }

  /** The plan a session made at `nowMs` would run. */
  private planAt(nowMs: number): SessionPlan | null {
    const c = this.conductor;
    return c ? planSession({ ...c.opts, nowMs }) : null;
  }

  /**
   * At the mic check: what would run if the countdown started now, and whether that is a different
   * plan from Start's (Lock in only now, or too late). A short plan shrinking by 15 s steps is shown
   * but not called a change.
   */
  private checkPlan(now: number): void {
    if (now - this.lastPlanCheck < 1) return;
    this.lastPlanCheck = now;
    const plan = this.planAt(Date.now() + COUNTDOWN_SEC * 1000);
    const label = plan && planHeading(plan);
    if (label === this.snap.planLabel) return;
    // "Time has moved on" is for a plan that got smaller; one that got longer is just shown.
    const changed = !!plan && !!this.startPlan && lessThan(plan, this.startPlan);
    let planNotice = this.snap.planNotice;
    if (plan && this.announcedPlan && !sameRounds(plan, this.announcedPlan)) {
      if (lessThan(plan, this.announcedPlan)) planNotice = `Time has moved on: this is now ${label}.`;
      this.announcedPlan = plan;
    }
    this.set({ planLabel: label, planChanged: changed, planNotice });
  }

  /** "Enable sound": play the partner again from this tap (the browser refused to autoplay it). */
  async enableSound(): Promise<void> {
    const ctx = this.ctx;
    // Any stopped state: phones report "interrupted" after a call, not "suspended".
    if (ctx && ctx.state !== "running" && ctx.state !== "closed") await ctx.resume().catch(() => undefined);
    // Still held by the device (the call isn't over): the offer stays, to tap again or to clear by itself.
    if (ctx && this.ctx === ctx && (ctx.state as string) !== "running" && ctx.state !== "closed") return;
    const ok = (await this.voice?.resumePlayback()) ?? true;
    if (!ok) return;
    this.engineBlocked = false;
    this.soundBlocked(false);
  }

  /**
   * Phones stop the audio engine for a call, Siri or the lock screen ("interrupted" or
   * "suspended"), and may only allow it to start again from a tap. Try once a second or two;
   * if it stays stopped, offer Enable sound (whose tap starts it), and nothing counts meanwhile.
   */
  private checkAudioRunning(now: number): void {
    const ctx = this.ctx;
    const state = ctx?.state as string | undefined;
    if (!ctx || state === "running" || state === "closed") {
      this.audioStoppedAt = null;
      // Back on its own (the call ended, the retry below worked): nobody should have to tap for it.
      if (this.engineBlocked && state === "running") {
        this.engineBlocked = false;
        const attempt = this.attempt;
        void (this.voice?.resumePlayback() ?? Promise.resolve(true)).then((ok) => {
          if (ok && attempt === this.attempt && this.ctx?.state === "running") this.soundBlocked(false);
        });
      }
      return;
    }
    if (this.audioStoppedAt === null) {
      this.audioStoppedAt = now;
      this.log?.add("note", { audioStopped: state ?? "unknown" });
    }
    if (now - this.audioResumeTriedAt >= 2) {
      this.audioResumeTriedAt = now;
      void ctx.resume().catch(() => undefined);
    }
    if (now - this.audioStoppedAt >= 1.5 && !this.snap.soundBlocked) {
      this.engineBlocked = true;
      this.soundBlocked(true);
    }
  }

  private soundBlocked(on: boolean): void {
    if (this.snap.soundBlocked === on) return;
    // Logged as a stretch like a pause: nothing said to a voice that couldn't be heard is scored.
    this.log?.add("note", { sound: on ? "blocked" : "on" });
    this.set({ soundBlocked: on });
  }

  ready(): void {
    if (!this.conductor || this.snap.stage !== "preflight") return;
    unlockChimes();
    // This tap also lets a voice the browser wouldn't autoplay be heard.
    if (this.snap.soundBlocked) void this.enableSound();
    this.readyPlan = this.planAt(Date.now() + COUNTDOWN_SEC * 1000);
    this.apply(this.conductor.startCountdown(mono(), Date.now()));
    this.set({ stage: "countdown", voiceIdle: false });
    void this.holdScreenAwake();
  }

  /** Pause and Resume: the conductor decides (and says when a pause ends, whatever ends it). */
  pause(): void {
    if (this.conductor) this.apply(this.conductor.pause(mono()));
  }
  resume(): void {
    if (this.conductor) this.apply(this.conductor.resume(mono()));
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
    if (this.snap.stage === "preflight" || this.snap.stage === "countdown") this.release(0);
  }

  private makeVoice(settings: SessionSettings, onUp: () => void): QueuedVoice {
    let self: QueuedVoice | null = null;
    // Only the voice the session is using now may touch it: a voice let go can still send late events.
    const current = () => self !== null && self === this.voice;
    const handlers: VoiceAdapterHandlers = {
      onRemoteStream: (s) => current() && this.engine?.connectAiStream(s),
      onReady: (r) => {
        if (!current() || !self) return;
        onUp();
        this.voiceReadyAt = mono();
        // Which model and reply timing the session started with, as it reports them (labels only).
        this.log?.add("voice_connected", { model: settings.voiceModel, live: r.model ?? null, eagerness: r.eagerness ?? null, createMs: r.createMs, connectMs: Math.round(r.connectMs), gen: this.voiceGen });
        // Mute first, then whatever the rounds asked for while it connected.
        self.inner.setInputMuted(this.voiceMuted);
        self.markReady();
        this.applyDuck();
        // A partner that is back isn't gone: what was said about an earlier drop no longer holds.
        const n = this.snap.notice;
        this.set({ voiceReady: true, voiceGone: false, ...(n === VOICE_LOST || n === RECONNECTING ? { notice: null } : {}) });
      },
      // The user's words stay on this device (rule 4); only word counts feed scoring.
      onTranscript: (who, text) => {
        if (!current()) return;
        if (who === "user" && text.trim()) this.log?.add("user_transcript", { text });
        // The partner's words are never stored: only how many, and whether it asked something
        // (that is what tells "mm-hm" from a short question).
        if (who === "ai" && text.trim()) {
          // Whether its turn so far ends on "ready" (Lock in's last words): a yes/no, like the question mark.
          this.aiTurnText = (this.aiTurnText + text).slice(-240);
          this.aiSaidReady = endsReady(this.aiTurnText.trim());
          const said = { words: (text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length, q: text.includes("?") };
          this.log?.add("ai_transcript", this.aiSaidReady ? { ...said, ready: true } : said);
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
        if (!current()) return;
        this.log?.add("error", { code: code ?? null });
        // The browser won't play the voice until a tap: until then nothing it asks can be answered.
        if (code === "autoplay") this.soundBlocked(true);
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
    this.cancelConnect?.();
    this.stopLiveClock();
    this.set({ voiceReady: false, caption: null });
    if (this.snap.stage !== "session" || this.disposed || this.liveCapped) return;
    if (reason === "content") return void this.set({ notice: VOICE_LOST, voiceGone: true });
    void this.reconnect();
  }

  private async connectVoice(): Promise<boolean> {
    const settings = this.snap.settings;
    if (!settings || this.liveCapped || this.disposed) return false;
    this.cancelConnect?.();
    let up!: () => void;
    const ready = new Promise<void>((r) => (up = r));
    const v = this.makeVoice(settings, () => up());
    this.voice = v;
    this.voiceGen++;
    this.voiceReadyAt = null;
    this.set({ voiceError: null, voiceIdle: false });
    // Only the live models bill by the minute; the test voice and budget mode don't.
    if (settings.voiceModel === "gpt-live" || settings.voiceModel === "gpt-realtime-2.1") this.liveSince ??= mono();
    // A voice that joins mid-session (after the Speed round or a long pause) starts with no memory.
    const background = voiceBackground(this.whatsAhead(), this.voiceGen > 1);
    if (background) v.addContext(background);
    // One deadline from the first request to the voice saying it's ready: a connection
    // that negotiates but never starts its session has failed too.
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancel!: () => void;
    const stop = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("it took too long")), CONNECT_TIMEOUT_SEC * 1000);
      cancel = () => reject(new Error("cancelled"));
    });
    this.cancelConnect = cancel;
    try {
      const eagerness = settings.eagerness ?? eagernessFor(this.conductor?.voiceRound() ?? null);
      await Promise.race([Promise.all([v.connect(this.mic!, { voice: settings.voice, purpose: "session", eagerness }), ready]), stop]);
      return v === this.voice;
    } catch (err) {
      if (v !== this.voice) return false; // let go while connecting
      const msg = err instanceof Error ? err.message : String(err);
      this.voice = null;
      this.stopLiveClock();
      void v.close(300).catch(() => undefined);
      // A limit message from the server already says what happened, in plain words; trying again now would only repeat it.
      const limit = LIMIT_MESSAGE.test(msg);
      this.set({ voiceReady: false, voiceError: limit ? "limit" : "retry", notice: limit ? msg : `Couldn't connect the voice: ${msg}` });
      this.log?.add("error", { code: "connect_failed" });
      return false;
    } finally {
      clearTimeout(timer);
      if (this.cancelConnect === cancel) this.cancelConnect = null;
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
    this.cancelConnect?.();
    this.stopLiveClock();
    this.set({ voiceReady: false, caption: null });
    if (!v) return;
    v.fadeOut(0.25);
    setTimeout(() => void v.close(2000), 300);
  }

  /** Bring a dropped voice back, mid-session: at most MAX_RECONNECTS times. */
  private async reconnect(): Promise<void> {
    if (this.reconnecting || !this.conductor) return;
    if (this.reconnects >= MAX_RECONNECTS) return void this.set({ notice: VOICE_LOST, voiceReady: false, voiceGone: true });
    this.reconnecting = true;
    this.reconnects++;
    this.set({ notice: RECONNECTING, voiceReady: false });
    const ok = await this.connectVoice();
    this.reconnecting = false;
    // Let go on purpose while it was connecting (a drill began, a pause): nothing failed, and the plan brings it back.
    if (!ok && this.snap.voiceError === null && !this.liveCapped) return void this.set({ notice: this.snap.notice === RECONNECTING ? null : this.snap.notice });
    if (!ok) return void this.set({ notice: VOICE_LOST, voiceGone: true });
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
    if (r.id === "game") {
      this.windingDown = true;
      // An offer to stop early has run its course: the round is ending anyway.
      if (this.snap.offerEnd) this.set({ offerEnd: false });
    }
    this.voice.addContext(roundEnding(next.id));
    this.log?.add("note", { handover: r.id, next: next.id });
  }

  /**
   * After the heads-up, once the voice has wrapped up and both are quiet, or the
   * user had the last word and nobody answered, the next round starts now instead
   * of after a silence (lib/session/wind-down.ts).
   */
  private advanceIfDone(now: number, userSpeaking: boolean, aiSpeaking: boolean): void {
    const c = this.conductor;
    if (!c || c.phase !== "round" || this.paused || this.headsUpFor !== c.index || this.handoverAt === null) return;
    const { lastStart, lastEnd } = this.ai;
    const aiAsked = lastStart !== null && this.aiSaid.some((w) => w.q && w.t >= lastStart - 0.5);
    const state = { now, handoverAt: this.handoverAt, userSpeaking, aiSpeaking, userLastAt: this.userHeardAt, userFrom: this.userFrom, aiStart: lastStart, aiEnd: lastEnd, aiAsked };
    if (!exchangeDone(state) && !leftUnanswered(state)) return;
    const r = c.schedule[c.index];
    const next = c.schedule[c.index + 1];
    const effects = c.advance(now);
    if (!effects.length) return;
    this.log?.add("note", { advance: r.id, next: next?.id ?? null });
    this.apply(effects);
  }

  /**
   * Lock in, the last round: once the voice has reflected back what the user said
   * and both are quiet, the closing line comes now rather than after a silence
   * (lib/session/wind-down.ts lockInDone, Conductor.finishLockIn).
   */
  private finishLockInIfDone(now: number, userSpeaking: boolean, aiSpeaking: boolean): void {
    const c = this.conductor;
    if (!c || c.phase !== "round" || this.paused || c.schedule[c.index]?.id !== "lockin") return;
    const l = this.lock;
    if (userSpeaking) {
      if (l.firstAt === null) l.firstAt = now;
      if (l.lastTick !== null) l.spokeSec += Math.min(0.5, now - l.lastTick);
    }
    l.lastTick = now;
    const { lastStart, lastEnd } = this.ai;
    if (readyTurnEnded({ now, aiSpeaking, aiStart: lastStart, aiEnd: lastEnd, aiSaidReady: this.aiSaidReady, userFirstAt: l.firstAt })) l.readySaid = true;
    const aiAsked = lastStart !== null && this.aiSaid.some((w) => w.q && w.t >= lastStart - 0.5);
    const state = { now, userSpeaking, aiSpeaking, userFirstAt: l.firstAt, userSpokeSec: l.spokeSec, userLastAt: this.userHeardAt, userFrom: this.userFrom, aiStart: lastStart, aiEnd: lastEnd, aiAsked, aiSaidReady: this.aiSaidReady, readySaid: l.readySaid };
    if (!lockInDone(state) || !c.finishLockIn(now)) return;
    this.log?.add("note", { lockinDone: true });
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
    // Lock in asks for as many points as they have, with a second pass only when there's time for one.
    const c = this.conductor;
    const r = c?.schedule.find((x) => x.id === id);
    const lock = { keyPoints: settings.keyPoints, lockInSec: r ? Math.max(0, r.end - Math.max(r.start, mono())) : undefined, lockInOnly: c?.plan?.kind === "lockin-only" };
    // Their material, or a note that names the kind of moment, already says what's ahead: the greeting doesn't ask again.
    const knowsWhatsAhead = (this.bank?.source === "material" && !!this.bank.context?.trim()) || (settings.mode === "quick" && situationOf(settings.material) !== null);
    const set = this.generalSet();
    const text = fresh
      ? `The user is back after a short pause. ${roundInstruction(settings.mode, id, { first: false, set, ...lock })}`
      : roundInstruction(settings.mode, id, { first: o.first, resumed: o.resumed, knowsWhatsAhead, set, ...lock });
    this.roundVoiceGen = this.voiceGen;
    this.voice?.instruct(text, { speak: true });
  }

  /**
   * What the app can tell about what's ahead in a general warm-up: a few words typed on Home, what
   * they said in the chat so far, a start time. Read on this device; the words go nowhere.
   */
  private cue(): Cue {
    const s = this.snap.settings;
    const said = joinTranscript((this.log?.events ?? []).filter((e) => e.type === "user_transcript").map((e) => String(e.data?.text ?? "")));
    return readCue({ typed: s?.material, said: said ? [said] : [], hasEventTime: s?.eventStartsAtMs != null });
  }

  /**
   * A general warm-up's built-in question set: what is known so far, and fixed once Game speed has
   * begun on it. Null with a preset, or when the questions come from their material.
   */
  private generalSet(): QuestionSet | null {
    const s = this.snap.settings;
    if (!s || s.mode !== "quick" || this.bank?.source === "material") return null;
    if (this.bankInUse && this.bank?.set) return this.bank.set;
    return this.cue().set;
  }

  /**
   * How the opening is held. A built-in set says what its first prompt asks for; an opening written
   * from their notes is theirs to give in full (it may run to several sentences with pauses), so the
   * voice waits through its pauses. Otherwise by the mode.
   */
  private hold(): Hold | undefined {
    return this.bank?.openerStyle ?? (this.bank?.source === "material" ? "full" : undefined);
  }

  /** What a voice that joins is told is ahead: the material's summary, or the kind of moment in the app's fixed words. */
  private whatsAhead(): string {
    if (this.bank?.source === "material") return this.bank.context ?? "";
    const set = this.generalSet();
    return set ? SET_LABEL[set] : "";
  }

  private startGame(): void {
    const settings = this.snap.settings!;
    if (!this.bankInUse && this.bank?.source !== "material") {
      if (!this.bank && hasMaterial(settings.material)) this.log?.add("error", { code: "plan_not_ready" });
      if (settings.mode === "quick") {
        // The later questions fit what is known by now (typed, or said in the chat); nothing known is a path of its own.
        const cue = this.cue();
        this.bank = generalBank(cue.set, this.visit);
        this.log?.add("note", { set: cue.set, cue: cue.from });
      } else this.bank ??= builtinBank(settings.mode);
    }
    const bank = (this.bank ??= builtinBank(settings.mode));
    // From here the bank is fixed: one that arrives later doesn't change the questions mid-round.
    this.bankInUse = true;
    // Say so, once, when the questions aren't from their material after all. The round carries on either way.
    if (hasMaterial(settings.material) && bank.source !== "material" && !this.saidGeneral) {
      this.saidGeneral = true;
      this.flashNotice("Your notes weren't read in time, so your partner is using built-in questions.", 12);
    }
    const window = bank.set ? null : openerWindow(settings.mode, settings.presentationTargetSec);
    this.game = new GameSpeed({
      mode: settings.mode,
      bank,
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
          this.voice?.instruct(gameStart(settings.mode, st.prompt, { resumed: st.resumed, carryOn: st.carryOn, hold: this.hold(), set: this.bank?.set }), { speak: true });
          const win = st.prompt.kind === "opener" && !this.bank?.set ? openerWindow(settings.mode, settings.presentationTargetSec) : null;
          this.roundVoiceGen = this.voiceGen;
          // On screen once the voice is heard asking it (tick), never before: until then the screen waits.
          this.captionNext = st.prompt;
          this.set({ prompt: null });
          // The opening's target window as numbers, so an exported session can be checked against it.
          this.log?.add("game", { step: "ask", kind: st.prompt.kind, level: st.prompt.level, text: st.prompt.text, ...(st.carryOn ? { carryOn: true } : {}), ...(win ? { openerMin: win[0], openerMax: win[1] } : {}) });
          break;
        case "queue":
          // The round is about to end: no new question, so it ends on a finished answer.
          if (this.windingDown) break;
          this.voice?.addContext(gameNext(st.prompt, !!st.replace, { afterOpening: this.game?.answeringOpener ?? false, mode: settings.mode, hold: this.hold() }));
          this.captionNext = st.prompt;
          this.log?.add("game", { step: "queue", kind: st.prompt.kind, level: st.prompt.level, text: st.prompt.text, replace: !!st.replace, ...(st.prompt.free ? { free: true } : {}) });
          break;
        case "nudge":
          // In the round's last seconds the voice is wrapping up: no new question on top of that.
          if (this.windingDown) break;
          this.voice?.instruct(gameNudge(st.prompt), { speak: true });
          this.captionNext = st.prompt;
          this.log?.add("game", { step: "nudge", level: st.prompt?.level ?? null, text: st.prompt?.text ?? null });
          break;
        case "pick_up":
          // The voice is already wrapping the round up: the round's end takes it from here.
          if (this.windingDown) break;
          this.voice?.instruct(gamePickUp(st.prompt), { speak: true });
          this.captionNext = st.prompt;
          this.log?.add("game", { step: "pick_up", kind: st.prompt.kind, level: st.prompt.level, text: st.prompt.text });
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
          // The round is winding down: the voice was told to ask nothing new, and the offer says to carry on.
          if (this.windingDown) break;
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

  /**
   * A pre-rendered line (public/audio/prompts) through the drill bus, so the analyzer hears it as the AI.
   * One that finishes loading after its moment has passed (a later round, the end) isn't played.
   */
  private async playLine(id: string): Promise<void> {
    const engine = this.engine;
    if (!engine || !this.drillBus) return;
    const gen = this.lineGen;
    try {
      const buf = await fetch(`/audio/prompts/${id}.mp3`)
        .then((r) => r.arrayBuffer())
        .then((b) => engine.ctx.decodeAudioData(b));
      if (gen !== this.lineGen || this.released || !this.drillBus) return;
      const src = engine.ctx.createBufferSource();
      src.buffer = buf;
      src.connect(this.drillBus);
      src.start();
    } catch {
      /* the line is on screen too */
    }
  }

  /** Game speed is over (next round, closing). The opening's length is read from the log afterwards, in one place. */
  private endGame(): void {
    if (!this.game) return;
    this.game = null;
    this.captionNext = null;
    this.set({ prompt: null, offerEnd: false });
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
          // A recorded line still loading for the round before is no longer wanted.
          this.lineGen++;
          if (e.first) {
            this.roundsStartWall = Date.now();
            // The countdown ran long (a throttled tab, a sleeping device): say what runs instead.
            const plan = this.conductor?.plan;
            if (plan && this.readyPlan && !sameRounds(plan, this.readyPlan)) this.flashNotice(`Time moved on during the countdown: this is now ${planHeading(plan)}.`, 12);
          }
          if (!e.resumed) this.roundsRun.push(e.round.id);
          if (e.round.id === "lockin" && !e.resumed) {
            this.lock = { firstAt: null, spokeSec: 0, lastTick: null, readySaid: false };
            this.aiSaidReady = false;
          }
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
        case "paused":
          if (e.on) {
            this.paused = true;
            this.stopSpeed(false);
            this.stopProof(false);
            this.log?.add("note", { action: "pause" });
          } else {
            this.paused = false;
            // The rounds left were re-timed: the wrap-up heads-up comes again at the new end.
            this.headsUpFor = -1;
            this.windingDown = false;
            // Logged once, before the round that follows, whether Resume, Skip or Wrap up ended it.
            this.log?.add("note", { action: "resume" });
          }
          break;
        case "say_closing":
          this.lineGen++;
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
          this.lineGen++;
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
    if (e.type === "speech_start") {
      this.speechOpen = e.at;
      // The voice's next words begin a new turn; whether the last one ended on "ready" stands until then.
      this.aiTurnText = "";
    }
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
      if (this.game && !this.paused && !this.snap.soundBlocked && !backchannel && this.gameAskHeard) this.runGame(this.game.onResponse(seconds, mono(), voiceFrom));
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
    this.checkAudioRunning(now);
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
    if (this.snap.stage === "preflight") this.checkPlan(now);
    // A mic check left idle: let the voice go rather than bill for it (I'm ready brings it back).
    if (this.snap.stage === "preflight" && this.voice?.isReady && this.voiceReadyAt !== null && now - this.voiceReadyAt > PREFLIGHT_IDLE_SEC) {
      this.log?.add("note", { preflightIdle: true });
      this.apply(this.conductor.releaseIdleVoice());
      this.set({ voiceIdle: true });
    }
    this.apply(this.conductor.tick({ mono: now, wallMs: Date.now(), userSpeaking, ai: { speaking: aiSpeaking, ...this.ai } }));
    if (this.disposed) return;
    this.handOver(now);
    this.advanceIfDone(now, userSpeaking, aiSpeaking);
    this.finishLockInIfDone(now, userSpeaking, aiSpeaking);
    // A hard cap on live-voice minutes in one session. The rounds carry on without it.
    if (this.liveSince !== null && this.liveSec + (now - this.liveSince) > SESSION_LIVE_CAP_SEC) {
      this.liveCapped = true;
      this.log?.add("note", { liveCap: true });
      this.releaseVoice();
      this.set({ notice: "The live voice has reached its limit for one session. The rest runs without it.", voiceGone: true });
    }
    // A real turn by the voice (a second of speech, not an "mm-hm"): it has asked, and the question on screen moves on.
    if (this.game && aiSpeaking && this.ai.lastStart !== null && now - Math.max(this.ai.lastStart, this.gameAskAt) >= 1.0) {
      this.gameAskHeard = true;
      if (this.captionNext) {
        this.set({ prompt: this.captionNext });
        this.captionNext = null;
      }
    }
    if (this.game && !this.paused && !this.snap.soundBlocked) {
      const c = this.conductor;
      const first = c.schedule[0];
      const progress = first ? (now - first.start) / Math.max(1, c.endAt - first.start) : 0;
      const r = c.schedule[c.index];
      const roundProgress = r && r.id === "game" ? (now - r.start) / Math.max(1, r.end - r.start) : 0;
      const roundLeftSec = r && r.id === "game" ? r.end - now : undefined;
      this.runGame(this.game.tick({ now, userSpeaking, aiSpeaking, aiLastEnd: this.ai.lastEnd, aiLastStart: this.ai.lastStart, progress, roundProgress, roundLeftSec }));
    }
    // The dial moves only when a new answer is measured.
    const responses = this.measurements.filter((m) => m.kind === "response").length;
    let dial = this.snap.dial;
    if (responses !== this.responsesSeen && this.log) {
      this.responsesSeen = responses;
      dial = dialValue(answersFromLog(this.log.events, this.thresholds, this.snap.settings?.mode), this.thresholds);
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
      // Nothing said in Lock in leaves nothing to check: that's "couldn't be checked", not "not heard".
      // No check at all when there were no points or Lock in never ran (the points are just shown).
      keyPointsCheck: !settings.keyPoints?.length || !this.roundsRun.includes("lockin") ? "none" : lockInTranscript(log) ? "checking" : "unavailable",
      bankSource: this.bank?.source ?? null,
      liveSec,
      proof: proofFromLog(log),
      kind: c.plan?.kind === "rest" ? "rest" : "warmup",
      sessionId,
      saveState: sessionId ? "saving" : "none",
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
      opener: openerFromLog(log, c.opts.mode)?.seconds ?? null,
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
    // The closing chime is the conductor's (its "chime" effect, just before this one): one ring, not two.
    this.release(2500);
    // Key points: did each come up in Lock in? A yes/no per point from the check model.
    const keyPoints = results.keyPointsCheck === "checking" ? this.checkKeyPoints(settings.keyPoints ?? [], log, results) : Promise.resolve(results.keyPoints);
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
      void saved.then((ok) => {
        if (this.snap.results?.sessionId === sessionId) this.set({ results: { ...this.snap.results, saveState: ok ? "saved" : "failed" } });
      });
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

  private async checkKeyPoints(points: string[], log: LogEvent[], forResults: SessionResults): Promise<KeyPointResult[]> {
    const unknown = points.map((point) => ({ point, said: null }));
    const transcript = lockInTranscript(log);
    // Only the scorecard these points belong to is updated.
    const show = (keyPoints: KeyPointResult[], keyPointsCheck: KeyPointsCheck) => {
      const cur = this.snap.results;
      if (cur && cur.startedAtMs === forResults.startedAtMs && cur.endedAtMs === forResults.endedAtMs) this.set({ results: { ...cur, keyPoints, keyPointsCheck } });
    };
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 12_000);
      const r = await fetch("/api/check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "points", points, transcript: transcript.slice(0, 8000) }),
        signal: ctrl.signal,
      });
      // The time limit covers the answer's body too.
      const j = (await r.json()) as { results?: unknown };
      clearTimeout(timer);
      if (!r.ok || !Array.isArray(j.results)) throw new Error("check failed");
      const said = pointsSaid(points, j.results);
      const kp = points.map((point, i) => ({ point, said: said[i] }));
      this.log?.add("key_points", { said });
      show(kp, "checked");
      return kp;
    } catch {
      show(unknown, "unavailable");
      return unknown;
    }
  }

  /** The microphone (or the audio check that listens to it) can't be used: say why, and let everything go now. */
  private failMic(kind: MicErrorKind): void {
    this.log?.add("error", { code: "mic_failed", kind });
    this.set({ stage: "error", notice: MIC_MESSAGES[kind], micError: kind, heardYou: false });
    this.release(0);
  }

  /** The microphone stopped (unplugged, Bluetooth dropped). Nothing after it can be heard. */
  private onMicEnded = (): void => {
    if (this.released) return;
    this.log?.add("error", { code: "mic_ended" });
    const stage = this.snap.stage;
    // At the mic check, "We can hear you" is no longer true: offer a fresh attempt instead.
    if (stage === "preflight") this.set({ heardYou: false, micError: "ended", notice: MIC_MESSAGES.ended });
    else if (stage === "countdown" || stage === "session") this.set({ micError: "ended", notice: MIC_MESSAGES.ended });
  };

  private async holdScreenAwake(): Promise<void> {
    try {
      const nav = navigator as Navigator & { wakeLock?: { request: (t: "screen") => Promise<{ release: () => Promise<void> }> } };
      const lock = (await nav.wakeLock?.request("screen")) ?? null;
      // The session may have ended while the browser was granting it.
      if (this.released) void lock?.release().catch(() => undefined);
      else this.wakeLock = lock;
    } catch {
      this.wakeLock = null;
    }
  }

  /** The tab is closing or navigating away: hang up and let the microphone go, rather than leave a session to time out. */
  private onPageHide = (): void => {
    if (["preflight", "countdown", "session", "closing"].includes(this.snap.stage)) {
      this.log?.add("note", { action: "pagehide" });
      this.set({ stage: "error", notice: "This warm-up stopped when the page was closed or left. Start a new one when you're ready.", micError: null });
    }
    void this.dispose();
  };

  /**
   * Let go of everything this attempt holds: the tick, the page listener, the wake
   * lock, drills and recorders, then the microphone, audio engine and audio context.
   * Safe to call any number of times. After the closing line the audio goes a moment
   * later (`audioDelayMs`), so a recorded closing line isn't cut off; anything else lets it go now.
   */
  private release(audioDelayMs: number): void {
    if (!this.released) {
      this.released = true;
      if (typeof window !== "undefined") window.removeEventListener("pagehide", this.onPageHide);
      if (this.timer) clearInterval(this.timer);
      this.timer = null;
      const lock = this.wakeLock;
      this.wakeLock = null;
      void lock?.release().catch(() => undefined);
      this.stopSpeed(false);
      this.stopProof(false);
    }
    if (audioDelayMs > 0 && !this.audioTimer && (this.mic || this.engine || this.ctx)) this.audioTimer = setTimeout(() => this.releaseAudio(), audioDelayMs);
    else if (audioDelayMs <= 0) this.releaseAudio();
  }

  private releaseAudio(): void {
    if (this.audioTimer) clearTimeout(this.audioTimer);
    this.audioTimer = null;
    const mic = this.mic;
    const engine = this.engine;
    const ctx = this.ctx;
    this.mic = null;
    this.engine = null;
    this.ctx = null;
    this.drillBus = null;
    for (const t of mic?.getTracks() ?? []) t.removeEventListener("ended", this.onMicEnded);
    if (mic) stopStream(mic);
    void engine?.close().catch(() => undefined);
    if (ctx && ctx.state !== "closed") void ctx.close().catch(() => undefined);
  }

  /** Stop this controller for good (Back, a new attempt, leaving the page). Safe to call more than once. */
  async dispose(): Promise<void> {
    this.disposed = true;
    this.attempt++;
    const v = this.voice;
    this.voice = null;
    this.cancelConnect?.();
    this.stopLiveClock();
    this.release(0);
    await v?.close(300).catch(() => undefined);
  }
}

function stopStream(s: MediaStream): void {
  for (const t of s.getTracks()) t.stop();
}
