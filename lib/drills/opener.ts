/**
 * The opening's target length, for the modes that have one. What the opening was
 * (its length, what carried it on) is read from the session's sounds in
 * lib/drills/opening.ts.
 */

/** Opener windows by mode (60–90 s for Interview; the user's own target for Presentation). */
export function openerWindow(mode: string, presentationTargetSec?: number): [number, number] | null {
  if (mode === "interview") return [60, 90];
  if (mode === "presentation") {
    const t = presentationTargetSec ?? 60;
    return [Math.round(t * 0.85), Math.round(t * 1.15)];
  }
  return null;
}
