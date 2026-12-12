/**
 * Lock in's key points: matching the checker's yes/no answers to the points
 * asked about, and what each point shows. Shared by the server route and the
 * browser. A point the checker didn't answer stays unknown (null): a missing
 * answer, or a check that failed, never reads as "you didn't say it".
 */

export type Said = boolean | null;

/** Where the check of the key points stands, for the whole list ("none": no points, or Lock in never ran). */
export type KeyPointsCheck = "none" | "checking" | "checked" | "unavailable";

/** What one key point shows. */
export type KeyPointState = "checking" | "heard" | "not_heard" | "unavailable";

const norm = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();

/** One yes/no per point: by position when the text matches, else by text; anything else is null. */
export function pointsSaid(points: string[], results: unknown): Said[] {
  const list = Array.isArray(results) ? (results as { point?: unknown; said?: unknown }[]).filter((r) => r && typeof r.point === "string") : [];
  const byText = new Map<string, Said>();
  for (const r of list) {
    const k = norm(r.point as string);
    if (!byText.has(k)) byText.set(k, typeof r.said === "boolean" ? r.said : null);
  }
  return points.map((point, i) => {
    const at = list[i];
    if (at && norm(at.point as string) === norm(point)) return typeof at.said === "boolean" ? at.said : null;
    return byText.get(norm(point)) ?? null;
  });
}

export function keyPointState(said: Said, check: KeyPointsCheck): KeyPointState {
  if (check === "checking") return "checking";
  if (check !== "checked" || said === null) return "unavailable";
  return said ? "heard" : "not_heard";
}

/** The words shown beside a point (and read out with it). */
export const KEY_POINT_LABEL: Record<KeyPointState, string> = {
  checking: "Checking…",
  heard: "Heard",
  not_heard: "Not heard this time",
  unavailable: "Couldn't be checked",
};
