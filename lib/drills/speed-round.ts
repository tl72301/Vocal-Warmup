import { CATEGORIES, LINES, SWITCH_QUESTIONS, seededOrder } from "@/content/drills";
import { scoreSprint, type SprintResult } from "./sprint";

/**
 * The Speed round, run by code. The live voice is
 * muted; prompts are pre-rendered clips played on this device, so we know
 * exactly what was asked and when it ended.
 *
 * 1. Category sprint(s): intro → category → "Go!" → 30 s recorded → counted in
 *    the background (transcribe → items → valid/invalid → code counts).
 * 2. Switch sprint: quick questions one after another until the round ends.
 *
 * The conductor owns the clock: `stop()` is called when the round ends, and
 * nothing here runs past `roundEnd`.
 */

export const SPRINT_SEC = 30;
/** After a question: wait this long for an answer to start, and cap the answer. */
const ANSWER_WAIT_SEC = 6;
const ANSWER_MAX_SEC = 10;
/** The answer is over after this much quiet. */
const ANSWER_GAP_SEC = 0.7;

export type SpeedState =
  | { kind: "intro" }
  | { kind: "sprint"; category: string; endsAt: number; bursts: number }
  | { kind: "between"; category: string }
  | { kind: "question"; text: string; asked: number }
  | { kind: "done" };

export interface SpeedApi {
  transcribe: (audio: Blob, category: string) => Promise<string>;
  segment: (category: string, chunk: string) => Promise<string[]>;
  check: (category: string, items: string[]) => Promise<{ item: string; valid: boolean }[]>;
}

export interface SpeedRoundDeps {
  ctx: AudioContext;
  /** Where prompt audio goes: the speakers and the analyzer's AI input. */
  outputs: AudioNode[];
  mic: MediaStream;
  /** Session clock, seconds. */
  now: () => number;
  userSpeaking: () => boolean;
  onState: (s: SpeedState) => void;
  onLog: (type: "drill" | "sprint_result", data: Record<string, unknown>) => void;
  onSprint: (r: SprintResult & { durationSec: number }) => void;
  api: SpeedApi;
  seed: number;
}

const promptUrl = (id: string) => `/audio/prompts/${id}.mp3`;
/** Quick questions loaded ahead of the one being asked. */
const QUESTIONS_AHEAD = 3;

export class SpeedRound {
  private stopped = false;
  private source: AudioBufferSourceNode | null = null;
  private recorder: MediaRecorder | null = null;
  private buffers = new Map<string, Promise<AudioBuffer | null>>();

  constructor(private readonly d: SpeedRoundDeps) {}

  private load(id: string): Promise<AudioBuffer | null> {
    let p = this.buffers.get(id);
    if (!p) {
      p = fetch(promptUrl(id))
        .then((r) => r.arrayBuffer())
        .then((b) => this.d.ctx.decodeAudioData(b))
        .catch(() => null);
      this.buffers.set(id, p);
    }
    return p;
  }

  private async play(id: string): Promise<void> {
    if (this.stopped) return;
    const buf = await this.load(id);
    if (!buf || this.stopped) return;
    await new Promise<void>((resolve) => {
      const src = this.d.ctx.createBufferSource();
      src.buffer = buf;
      for (const o of this.d.outputs) src.connect(o);
      src.onended = () => resolve();
      this.source = src;
      src.start();
    });
    this.source = null;
  }

  private wait(sec: number): Promise<void> {
    const until = this.d.now() + sec;
    return new Promise((resolve) => {
      const tick = () => (this.stopped || this.d.now() >= until ? resolve() : setTimeout(tick, 40));
      tick();
    });
  }

  /** Run until done or `roundEnd` (session clock, seconds). */
  async run(roundEnd: number, opts: { sprints: number; switchOnly?: boolean }): Promise<void> {
    const left = () => roundEnd - this.d.now();
    const cats = seededOrder(CATEGORIES, this.d.seed).slice(0, opts.switchOnly ? 0 : opts.sprints);
    const questions = seededOrder(SWITCH_QUESTIONS, this.d.seed + 1);
    // The clips it plays first are fetched first, on their own, so they aren't sharing a slow
    // connection with two dozen others; then what comes next, a few ahead. A round resumed
    // after a pause has no sprint, so no sprint lines.
    const first = cats.length ? [LINES.sprintIntro.id, LINES.ready.id, cats[0].id, LINES.go.id] : [LINES.switchIntro.id, ...questions.slice(0, 2).map((q) => q.id)];
    const next = [
      ...(cats.length ? [LINES.sprintDone.id, LINES.switchIntro.id] : []),
      ...(cats.length > 1 ? [LINES.sprintAgain.id, ...cats.slice(1).map((c) => c.id)] : []),
      ...questions.slice(0, QUESTIONS_AHEAD).map((q) => q.id),
      LINES.moveOn.id,
    ];
    void Promise.all(first.map((id) => this.load(id))).then(() => next.forEach((id) => void this.load(id)));

    for (const [k, cat] of cats.entries()) {
      // A sprint needs its 30 s plus the prompts around it.
      if (this.stopped || left() < SPRINT_SEC + 9) break;
      this.d.onState({ kind: "intro" });
      await this.play(k === 0 ? LINES.sprintIntro.id : LINES.sprintAgain.id);
      await this.play(LINES.ready.id);
      this.d.onState({ kind: "between", category: cat.name });
      await this.play(cat.id);
      await this.play(LINES.go.id);
      if (this.stopped) break;
      const duration = Math.min(SPRINT_SEC, left() - 2);
      this.d.onLog("drill", { kind: "sprint_start", category: cat.name, durationSec: duration });
      const rec = await this.record(cat.name, duration);
      // Cut short (Pause, Skip, End): dropped before anything is uploaded. A part of a sprint
      // isn't a sprint, and its count would be read as 30 seconds' worth.
      if (!rec.complete) {
        this.d.onLog("drill", { kind: "sprint_cancelled", category: cat.name, recordedSec: +rec.recordedSec.toFixed(1) });
        break;
      }
      this.d.onLog("drill", { kind: "sprint_end", category: cat.name });
      await this.play(LINES.sprintDone.id);
      // Counted in the background: a sprint that ran to the end still counts if the round stops meanwhile.
      if (rec.blob) void this.count(cat.name, rec.blob, duration);
    }

    if (!this.stopped && left() > 8) {
      this.d.onState({ kind: "between", category: "" });
      await this.play(LINES.switchIntro.id);
    }
    let asked = 0;
    for (const q of questions) {
      if (this.stopped || left() < ANSWER_WAIT_SEC + 2) break;
      asked++;
      // Keep a few questions ahead loaded.
      const ahead = questions[asked - 1 + QUESTIONS_AHEAD];
      if (ahead) void this.load(ahead.id);
      this.d.onState({ kind: "question", text: q.text, asked });
      this.d.onLog("drill", { kind: "question", id: q.id });
      await this.play(q.id);
      const answered = await this.awaitAnswer(roundEnd);
      if (!answered && !this.stopped && left() > ANSWER_WAIT_SEC + 3) await this.play(LINES.moveOn.id);
      await this.wait(0.35);
    }
    this.d.onState({ kind: "done" });
  }

  /** Wait for an answer to start (up to 6 s) and finish (quiet for 0.7 s, at most 10 s). */
  private async awaitAnswer(roundEnd: number): Promise<boolean> {
    const start = this.d.now();
    let began: number | null = null;
    let quietSince: number | null = null;
    while (!this.stopped && this.d.now() < roundEnd) {
      const t = this.d.now();
      const speaking = this.d.userSpeaking();
      if (began === null) {
        if (speaking) began = t;
        else if (t - start > ANSWER_WAIT_SEC) return false;
      } else {
        if (speaking) quietSince = null;
        else quietSince ??= t;
        if ((quietSince !== null && t - quietSince >= ANSWER_GAP_SEC) || t - began > ANSWER_MAX_SEC) return true;
      }
      await this.wait(0.05);
    }
    return began !== null;
  }

  /** Records for `sec` seconds; `complete` only if it ran to the end (not stopped part-way). */
  private async record(category: string, sec: number): Promise<{ blob: Blob | null; complete: boolean; recordedSec: number }> {
    const type = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"].find((t) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(t));
    const began = this.d.now();
    let rec: MediaRecorder;
    try {
      rec = new MediaRecorder(this.d.mic, type ? { mimeType: type, audioBitsPerSecond: 32000 } : { audioBitsPerSecond: 32000 });
    } catch {
      await this.wait(sec);
      return { blob: null, complete: !this.stopped, recordedSec: this.d.now() - began };
    }
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    const done = new Promise<void>((r) => (rec.onstop = () => r()));
    this.recorder = rec;
    rec.start(1000);
    // Live ticks: one per burst of speech, as a sense of momentum (not the count).
    const endsAt = this.d.now() + sec;
    let bursts = 0;
    let was = false;
    while (!this.stopped && this.d.now() < endsAt) {
      const s = this.d.userSpeaking();
      if (s && !was) bursts++;
      was = s;
      this.d.onState({ kind: "sprint", category, endsAt, bursts });
      await this.wait(0.05);
    }
    // Whether it ran its length is decided when the loop ends, not when the recorder stops.
    const complete = !this.stopped && this.d.now() >= endsAt;
    const recordedSec = Math.min(sec, this.d.now() - began);
    if (rec.state !== "inactive") rec.stop();
    await done;
    this.recorder = null;
    return { blob: chunks.length ? new Blob(chunks, { type: rec.mimeType || type || "audio/webm" }) : null, complete, recordedSec };
  }

  private async count(category: string, blob: Blob, durationSec: number): Promise<void> {
    try {
      const transcript = await this.d.api.transcribe(blob, category);
      const result = await scoreSprint(category, transcript, { segment: this.d.api.segment, check: this.d.api.check });
      this.d.onLog("sprint_result", { category, count: result.count, distinct: Object.keys(result.verdicts).length, durationSec });
      this.d.onSprint({ ...result, durationSec });
    } catch (err) {
      this.d.onLog("drill", { kind: "sprint_failed", category, error: err instanceof Error ? err.message.slice(0, 80) : "error" });
    }
  }

  stop(): void {
    this.stopped = true;
    try {
      this.source?.stop();
    } catch {
      /* already stopped */
    }
    if (this.recorder && this.recorder.state !== "inactive") this.recorder.stop();
  }
}

/** Browser API client for the drill routes. */
export const speedApi: SpeedApi = {
  async transcribe(audio, category) {
    const form = new FormData();
    form.set("audio", audio, "sprint");
    form.set("category", category);
    const r = await fetch("/api/transcribe", { method: "POST", body: form });
    const j = (await r.json()) as { text?: string; error?: string };
    if (!r.ok) throw new Error(j.error ?? "transcription failed");
    return j.text ?? "";
  },
  async segment(category, chunk) {
    const r = await fetch("/api/check", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "segment", category, chunk }) });
    const j = (await r.json()) as { items?: string[]; error?: string };
    // A failed split is a failure, not "one item": the sprint is then left unmeasured.
    if (!r.ok || !Array.isArray(j.items)) throw new Error(j.error ?? "split failed");
    return j.items;
  },
  async check(category, items) {
    if (!items.length) return [];
    const r = await fetch("/api/check", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "items", category, items }) });
    const j = (await r.json()) as { results?: { item: string; valid: boolean }[]; error?: string };
    if (!r.ok) throw new Error(j.error ?? "check failed");
    return j.results ?? [];
  },
};
