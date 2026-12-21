import { useSyncExternalStore } from "react";
import { CHIME_TONES, DEFAULT_CHIME_TONE, DEFAULT_EDGE, DEFAULT_PALETTE, EDGES, SETTINGS_KEY, isPalette, type ChimeTone, type EdgeStyle, type Palette } from "@/lib/look";

/**
 * Settings, kept on this device (localStorage). Small, readable, and safe to
 * lose: every value has a default, and anything unexpected falls back to it.
 */

export const SETTINGS_VOICES = ["marin", "gleam", "meridian", "vesper"] as const;
export type SettingsVoice = (typeof SETTINGS_VOICES)[number];

export interface Settings {
  voice: SettingsVoice;
  /** Show the partner's words as text while it speaks (off by default: the session screen has no transcript). */
  captions: boolean;
  /** The soft chime at the start, between rounds and at the end. */
  chimes: boolean;
  /** What the chime sounds like. */
  chimeTone: ChimeTone;
  /** The colours of the two fields and the band between them. */
  palette: Palette;
  /** How the edge of a field moves while its owner speaks. */
  edge: EdgeStyle;
  /**
   * Keep the Warm-up score out of sight until the event has started (only when a start time was
   * given). On by default: a number minutes before the event can
   * unsettle more than it helps; "Show it now" is one tap away.
   */
  hideScore: boolean;
  /** Most live-voice minutes in one day (a cost guard). */
  dailyCapMin: number;
  /** Budget mode: turn-based speech (transcribe → small model → text-to-speech) instead of the live voice. */
  budget: boolean;
  /** Proof mode: a one-minute number check before and after each warm-up (off by default). */
  proof: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  voice: "marin",
  captions: false,
  chimes: true,
  chimeTone: DEFAULT_CHIME_TONE,
  palette: DEFAULT_PALETTE,
  edge: DEFAULT_EDGE,
  hideScore: true,
  dailyCapMin: 60,
  budget: false,
  proof: false,
};
export const DAILY_CAP_CHOICES = [20, 40, 60, 120] as const;
/** A hard cap of 18 live minutes in one session. */
export const SESSION_LIVE_CAP_SEC = 18 * 60;

const KEY = SETTINGS_KEY;
const listeners = new Set<() => void>();
let cache: Settings | null = null;

export function sanitize(v: unknown): Settings {
  const o = (v && typeof v === "object" ? v : {}) as Partial<Record<keyof Settings, unknown>>;
  return {
    voice: (SETTINGS_VOICES as readonly unknown[]).includes(o.voice) ? (o.voice as SettingsVoice) : DEFAULT_SETTINGS.voice,
    captions: typeof o.captions === "boolean" ? o.captions : DEFAULT_SETTINGS.captions,
    chimes: typeof o.chimes === "boolean" ? o.chimes : DEFAULT_SETTINGS.chimes,
    chimeTone: (CHIME_TONES as readonly unknown[]).includes(o.chimeTone) ? (o.chimeTone as ChimeTone) : DEFAULT_SETTINGS.chimeTone,
    palette: isPalette(o.palette) ? o.palette : DEFAULT_SETTINGS.palette,
    edge: (EDGES as readonly unknown[]).includes(o.edge) ? (o.edge as EdgeStyle) : DEFAULT_SETTINGS.edge,
    hideScore: typeof o.hideScore === "boolean" ? o.hideScore : DEFAULT_SETTINGS.hideScore,
    dailyCapMin: typeof o.dailyCapMin === "number" && o.dailyCapMin >= 5 && o.dailyCapMin <= 600 ? Math.round(o.dailyCapMin) : DEFAULT_SETTINGS.dailyCapMin,
    budget: typeof o.budget === "boolean" ? o.budget : DEFAULT_SETTINGS.budget,
    proof: typeof o.proof === "boolean" ? o.proof : DEFAULT_SETTINGS.proof,
  };
}

export function loadSettings(): Settings {
  if (cache) return cache;
  try {
    cache = sanitize(JSON.parse(localStorage.getItem(KEY) ?? "{}"));
  } catch {
    cache = DEFAULT_SETTINGS;
  }
  return cache;
}

export function saveSettings(patch: Partial<Settings>): Settings {
  cache = sanitize({ ...loadSettings(), ...patch });
  try {
    localStorage.setItem(KEY, JSON.stringify(cache));
  } catch {
    /* private mode: the choice lasts for this visit */
  }
  for (const l of listeners) l();
  return cache;
}

export function resetSettings(): void {
  cache = DEFAULT_SETTINGS;
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
  for (const l of listeners) l();
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  const onStorage = (e: StorageEvent) => {
    if (e.key === KEY) {
      cache = null;
      fn();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(fn);
    window.removeEventListener("storage", onStorage);
  };
}

/** Settings as React state. Renders the defaults on the server and on first paint. */
export function useSettings(): Settings {
  return useSyncExternalStore(subscribe, loadSettings, () => DEFAULT_SETTINGS);
}
