import { builtinBank } from "@/content/game";
import type { Mode } from "@/lib/conductor/plan";
import { deletedSince, getStoredBank, storeBank } from "@/lib/store/db";
import type { QuestionBank } from "./types";

/**
 * Gets the question bank for a session: from the user's material through
 * /api/plan (cached on this device by a hash of mode + material, so the same
 * material is sent once), or the built-in bank when there is no material.
 * Concurrent calls for the same material share one request.
 */

const inflight = new Map<string, Promise<QuestionBank>>();

export const MIN_MATERIAL_CHARS = 40;

export function hasMaterial(material: string | undefined): material is string {
  return !!material && material.trim().length >= MIN_MATERIAL_CHARS;
}

/**
 * What Home says about the material box: nothing typed, too short to be used (the
 * session would run on general questions), or enough to write questions from.
 * The minimum keeps a request to the planning model for material it can use.
 */
export function materialState(material: string | undefined): "none" | "short" | "enough" {
  const n = material?.trim().length ?? 0;
  return n === 0 ? "none" : hasMaterial(material) ? "enough" : "short";
}

async function hash(text: string): Promise<string> {
  const data = new TextEncoder().encode(text);
  const d = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function getBank(mode: Mode, material: string | undefined): Promise<QuestionBank> {
  if (!hasMaterial(material)) return builtinBank(mode);
  const text = material.trim();
  const id = await hash(`${mode}\n${text}`);
  const cached = await getStoredBank(id);
  if (cached?.questions.length) return cached;
  let p = inflight.get(id);
  if (!p) {
    p = (async () => {
      const askedAt = Date.now();
      const r = await fetch("/api/plan", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mode, material: text }) });
      const j = (await r.json().catch(() => ({}))) as { bank?: QuestionBank; error?: string };
      if (!r.ok || !j.bank?.questions?.length) throw new Error(j.error ?? `Couldn't read the material (${r.status})`);
      // Deleted everything while it was being written: use it for this session, but don't keep it.
      if (!deletedSince(askedAt)) void storeBank(id, j.bank);
      return j.bank;
    })().finally(() => inflight.delete(id));
    inflight.set(id, p);
  }
  return p;
}
