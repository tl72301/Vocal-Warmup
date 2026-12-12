import type { LengthMin, Mode } from "@/lib/conductor/plan";

/**
 * What's typed on Home, kept for this visit only (sessionStorage, this tab),
 * one draft per mode, so "Warm up again" keeps it and switching from a
 * Presentation to a Quick warm-up doesn't carry the talk's key points over.
 * A new visit starts empty: old points shouldn't stay saved. Never sent
 * anywhere. Cleared by "Delete my data".
 */

export const MAX_MATERIAL_CHARS_CLIENT = 12_000;
/** Earlier versions kept the setup across visits under this key; it's removed on load. */
// Storage keys keep the name from before the rename to Vocal Warmup, so nothing saved is lost.
const LEGACY_KEY = "on-deck:setup";
const KEY = "on-deck:setup:visit";

export interface Draft {
  material: string;
  keyPoints: string[];
}

export interface SavedSetup {
  mode: Mode;
  drafts: Partial<Record<Mode, Draft>>;
  presentationTargetSec: number;
  /** The start time chosen this visit (epoch ms), so a reload or "Warm up again" keeps it. */
  eventAt?: number | null;
  /** The length chosen this visit, so Back from the mic check keeps it. */
  lengthMin?: LengthMin;
}

/** Set once a warm-up has been started on this device: Home then skips the long introduction. */
const SEEN_KEY = "on-deck:seen";
export function hasWarmedUpBefore(): boolean {
  try {
    return localStorage.getItem(SEEN_KEY) === "1";
  } catch {
    return false;
  }
}
export function markWarmedUp(): void {
  try {
    localStorage.setItem(SEEN_KEY, "1");
  } catch {
    /* private mode: fine */
  }
}

const MODES: Mode[] = ["interview", "exam", "presentation", "quick"];

export const emptyDraft = (): Draft => ({ material: "", keyPoints: ["", "", ""] });

function cleanDraft(v: unknown): Draft {
  const d = (v ?? {}) as Partial<Draft>;
  const pts = Array.isArray(d.keyPoints) ? d.keyPoints.map(String).slice(0, 3) : [];
  while (pts.length < 3) pts.push("");
  return { material: typeof d.material === "string" ? d.material.slice(0, MAX_MATERIAL_CHARS_CLIENT) : "", keyPoints: pts };
}

export function loadSetup(): SavedSetup | null {
  try {
    localStorage.removeItem(LEGACY_KEY);
  } catch {
    /* ignore */
  }
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<SavedSetup>;
    const drafts: Partial<Record<Mode, Draft>> = {};
    for (const m of MODES) if (v.drafts?.[m]) drafts[m] = cleanDraft(v.drafts[m]);
    return {
      mode: MODES.includes(v.mode as Mode) ? (v.mode as Mode) : "presentation",
      drafts,
      presentationTargetSec: typeof v.presentationTargetSec === "number" ? v.presentationTargetSec : 60,
      eventAt: typeof v.eventAt === "number" && v.eventAt > Date.now() ? v.eventAt : null,
      lengthMin: v.lengthMin === 5 || v.lengthMin === 10 || v.lengthMin === 15 ? v.lengthMin : undefined,
    };
  } catch {
    return null;
  }
}

export function saveSetup(s: SavedSetup): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* private mode: fine */
  }
}

export function clearSetup(): void {
  for (const store of [() => localStorage.removeItem(LEGACY_KEY), () => localStorage.removeItem(SEEN_KEY), () => sessionStorage.removeItem(KEY)]) {
    try {
      store();
    } catch {
      /* ignore */
    }
  }
}
