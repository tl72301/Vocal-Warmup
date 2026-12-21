import Dexie, { type Table } from "dexie";
import type { LengthMin, Mode } from "@/lib/conductor/plan";
import type { LogEvent } from "@/lib/events/log";
import type { QuestionBank } from "@/lib/plan/types";
import { clearSetup } from "@/lib/plan/setup-store";
import { DEFAULT_THRESHOLDS, SCORE_VERSION, isComplete, type Scorecard, type Sprint, type Thresholds } from "@/lib/scoring/score";

/**
 * On-device storage (IndexedDB via Dexie). Transcripts, timings and scores
 * live only here (rule 4): nothing in this file talks to a server.
 */

export interface StoredSession {
  id: string;
  /** Which scoring produced `scorecard` (absent = 1). Bests and "sharp" only use the current one. */
  v?: number;
  mode: Mode;
  lengthMin: LengthMin;
  startedAt: number;
  endedAt: number;
  plannedSec: number;
  ranSec: number;
  reason: string;
  scorecard: Scorecard;
  thresholds: Thresholds;
  sprints: Sprint[];
  /** The full event log (includes the user's transcript fragments). */
  log: LogEvent[];
  /** Key points and whether each came up in Lock in. */
  keyPoints?: { point: string; said: boolean | null }[];
  /** Seconds of live voice this session used (0 for the test voice and budget mode). */
  liveSec?: number;
  /** Which voice ran it. */
  voiceModel?: string;
  /** "rest": two number checks with quiet time between (proof mode's comparison). */
  kind?: "warmup" | "rest";
  /** Proof mode: the longest string said backwards before and after. */
  proof?: { before: number | null; after: number | null } | null;
  /** When the user's event starts (epoch ms), null for an untimed warm-up; absent in sessions saved by older versions. */
  eventStartsAtMs?: number | null;
  /** The user asked to see the score before the event ("Show it now"). */
  scoreShown?: boolean;
}

/** A question bank made from the user's material, cached so the same material isn't sent twice. */
export interface StoredBank {
  /** SHA-256 of mode + material. */
  id: string;
  createdAt: number;
  bank: QuestionBank;
}

class VocalWarmupDB extends Dexie {
  sessions!: Table<StoredSession, string>;
  banks!: Table<StoredBank, string>;
  constructor() {
    // The database keeps its name from before the rename to Vocal Warmup: a new name would lose every saved session.
    super("on-deck");
    this.version(1).stores({ sessions: "id, mode, startedAt" });
    this.version(2).stores({ sessions: "id, mode, startedAt", banks: "id, createdAt" });
  }
}

let db: VocalWarmupDB | null = null;
function open(): VocalWarmupDB | null {
  if (typeof indexedDB === "undefined") return null;
  db ??= new VocalWarmupDB();
  return db;
}

/** Save a session. Throws when this device can't store it (no IndexedDB, blocked, full), so the screen can say so. */
export async function saveSession(s: StoredSession): Promise<void> {
  const d = open();
  if (!d) throw new Error("No storage on this device");
  await d.sessions.put(s);
}

/**
 * Change a saved session. Never creates one: a session deleted in the meantime
 * stays deleted (the late key-point check, "Show it now"). True if it was there.
 */
export async function updateSession(id: string, changes: Partial<Omit<StoredSession, "id">>): Promise<boolean> {
  try {
    return ((await open()?.sessions.update(id, changes)) ?? 0) > 0;
  } catch {
    return false;
  }
}

/**
 * Settings, "Save the score for later": a score stays out of sight until its event
 * has started, unless the user chose to see it. Sessions saved before the event time
 * was stored are visible: their events are long past.
 */
export function scoreHidden(s: Pick<StoredSession, "eventStartsAtMs" | "scoreShown"> & { scorecard?: { warmup: number | null } }, hideScore: boolean, nowMs: number): boolean {
  // A session without a score has nothing waiting: never offer to show one.
  if (s.scorecard && s.scorecard.warmup === null) return false;
  return hideScore && !s.scoreShown && typeof s.eventStartsAtMs === "number" && nowMs < s.eventStartsAtMs;
}

/** Which sessions' scores may be shown right now (see scoreHidden). Everything, unless told otherwise. */
export type Visible = (s: StoredSession) => boolean;
export const visibleNow = (hideScore: boolean, nowMs = Date.now()): Visible => (s) => !scoreHidden(s, hideScore, nowMs);

export async function sessionsFor(mode?: Mode): Promise<StoredSession[]> {
  const d = open();
  if (!d) return [];
  const all = mode ? await d.sessions.where("mode").equals(mode).toArray() : await d.sessions.toArray();
  return all.sort((a, b) => a.startedAt - b.startedAt);
}

/** How many sessions this device has kept (the built-in questions vary from visit to visit). */
export async function sessionCount(): Promise<number> {
  const d = open();
  if (!d) return 0;
  try {
    return await d.sessions.count();
  } catch {
    return 0;
  }
}

/** Scored by the current scoring: comparable with a session scored today. */
export const isCurrent = (s: StoredSession): boolean => (s.v ?? 1) === SCORE_VERSION;

/** Sessions the user's "sharp" start is taken from: completed, current scoring, enough answers. */
function baselineSessions(list: StoredSession[]): StoredSession[] {
  return list.filter((s) => isCurrent(s) && s.kind !== "rest" && s.reason !== "user_ended" && s.scorecard.medianResponseSec !== null && s.scorecard.answersScored >= 3);
}

export const BASELINE_SESSIONS = 3;

/**
 * What the next session in this mode needs. The scale is the same for everyone
 * (DEFAULT_THRESHOLDS). After three good sessions, `sharpSec` is the user's
 * own quickest session median: Game speed uses it for the early-end offer.
 */
export async function thresholdsFor(mode: Mode): Promise<{ thresholds: Thresholds; sharpSec: number | null; baselineCount: number }> {
  try {
    const list = baselineSessions(await sessionsFor(mode)).slice(-10);
    const medians = list.map((s) => s.scorecard.medianResponseSec as number);
    return { thresholds: DEFAULT_THRESHOLDS, sharpSec: medians.length >= BASELINE_SESSIONS ? Math.min(...medians) : null, baselineCount: list.length };
  } catch {
    return { thresholds: DEFAULT_THRESHOLDS, sharpSec: null, baselineCount: 0 };
  }
}

/**
 * Counts toward a personal best: scored the current way, a warm-up (not a rest
 * session), and built from every part its mode weighs. A score re-normalized over
 * fewer parts is kept and shown, marked as partly measured, but isn't a best.
 */
export const comparable = (s: StoredSession): boolean => isCurrent(s) && s.kind !== "rest" && isComplete(s.mode, s.scorecard);

/** The best comparable score; a score still saved for later is left out, so a best can't give it away. */
export const bestOf = (list: StoredSession[], visible: Visible = () => true): number | null => {
  const w = list.filter((s) => comparable(s) && visible(s)).map((s) => s.scorecard.warmup as number);
  return w.length ? Math.max(...w) : null;
};

/** The best Warm-up score in this mode among comparable sessions, optionally leaving one out. */
export async function bestsFor(mode: Mode, exceptId?: string, visible?: Visible): Promise<{ warmup: number | null; count: number }> {
  try {
    const list = (await sessionsFor(mode)).filter((s) => s.id !== exceptId);
    return { warmup: bestOf(list, visible), count: list.filter((s) => s.kind !== "rest").length };
  } catch {
    return { warmup: null, count: 0 };
  }
}

const DELETED_KEY = "on-deck:deleted-at";

/** Whether "Delete everything" ran (in any tab) after `ms`: an answer to a request made before it isn't stored. */
export function deletedSince(ms: number): boolean {
  try {
    return Number(localStorage.getItem(DELETED_KEY) ?? 0) >= ms;
  } catch {
    return false;
  }
}

export async function deleteAll(): Promise<void> {
  try {
    localStorage.setItem(DELETED_KEY, String(Date.now()));
  } catch {
    /* no storage to protect */
  }
  await open()?.sessions.clear();
  await open()?.banks.clear();
  clearSetup();
}

const KEEP_BANKS = 20;

export async function getStoredBank(id: string): Promise<QuestionBank | null> {
  try {
    return (await open()?.banks.get(id))?.bank ?? null;
  } catch {
    return null;
  }
}

export async function storeBank(id: string, bank: QuestionBank): Promise<void> {
  try {
    const d = open();
    if (!d) return;
    await d.banks.put({ id, createdAt: Date.now(), bank });
    const old = await d.banks.orderBy("createdAt").reverse().offset(KEEP_BANKS).primaryKeys();
    if (old.length) await d.banks.bulkDelete(old);
  } catch {
    /* storage is a convenience here */
  }
}

export async function exportAll(): Promise<StoredSession[]> {
  return sessionsFor();
}

/** Live-voice seconds used since local midnight (for the daily cap in Settings). */
export async function liveSecToday(nowMs = Date.now()): Promise<number> {
  try {
    const d = new Date(nowMs);
    const midnight = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const list = await sessionsFor();
    return list.filter((s) => s.startedAt >= midnight).reduce((a, s) => a + (s.liveSec ?? 0), 0);
  } catch {
    return 0;
  }
}

export interface ModeSummary {
  mode: Mode;
  sessions: StoredSession[];
  bests: { warmup: number | null };
}

/** Everything the History screen shows, by mode, newest session first. */
export async function historyByMode(visible?: Visible): Promise<ModeSummary[]> {
  const all = await sessionsFor();
  const modes: Mode[] = ["interview", "exam", "presentation", "quick"];
  return modes.map((mode) => {
    const sessions = all.filter((s) => s.mode === mode);
    return { mode, sessions: [...sessions].reverse(), bests: { warmup: bestOf(sessions, visible) } };
  });
}
