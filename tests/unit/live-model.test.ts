import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { createLiveSession, modelUnavailable } from "@/lib/voice/live-create";
import { LIVE_FALLBACK, LIVE_MODEL, isEagerness, liveModels, liveSession } from "@/lib/voice/session-config";
import { Conductor } from "@/lib/conductor/conductor";
import { eagernessFor } from "@/content/rounds";

/** A fake POST /v1/live/sessions: one response per call, in order; records what each call asked for. */
function fakeApi(...responses: { status: number; body: unknown }[]) {
  const asked: Record<string, unknown>[] = [];
  const f = vi.fn(async (_url: unknown, init?: { body?: unknown }) => {
    asked.push(JSON.parse(String(init?.body)).session);
    const r = responses[asked.length - 1] ?? responses[responses.length - 1];
    return new Response(JSON.stringify(r.body), { status: r.status });
  });
  return { f: f as unknown as typeof fetch, asked };
}
const created = { session: { id: "sess_1" }, transport: { type: "webrtc", sdp: "answer" } };
const sessionFor = (model: string) => liveSession("marin", "session", { model: model as never, eagerness: "low" });

describe("the voice model", () => {
  it("is GPT-Live 1.2, with 1.1 to fall back to", () => {
    expect(LIVE_MODEL).toBe("gpt-live-1.2");
    expect(liveModels()).toEqual(["gpt-live-1.2", "gpt-live-1.1"]);
  });

  it("a deployment can roll back to an earlier model, and nothing else", () => {
    expect(liveModels("gpt-live-1.1")).toEqual([LIVE_FALLBACK]);
    expect(liveModels("gpt-live-1")).toEqual(["gpt-live-1", "gpt-live-1.1"]);
    expect(liveModels("gpt-5")).toEqual(["gpt-live-1.2", "gpt-live-1.1"]);
  });

  it("asks for a reply timing only when one is chosen", () => {
    expect(liveSession("marin", "session", { eagerness: "low" })).toMatchObject({ model: LIVE_MODEL, speech_eagerness: "low", store: false });
    expect(liveSession("marin", "session")).not.toHaveProperty("speech_eagerness");
    expect(isEagerness("low")).toBe(true);
    expect(isEagerness("sometimes")).toBe(false);
  });
});

describe("starting a session falls back only when the model itself is the problem", () => {
  it("started on the first model: one request", async () => {
    const api = fakeApi({ status: 201, body: created });
    const r = await createLiveSession("k", "offer", sessionFor, liveModels(), api.f);
    expect(r).toMatchObject({ ok: true, model: "gpt-live-1.2", sessionId: "sess_1", sdp: "answer", passed: [] });
    expect(api.asked).toHaveLength(1);
  });

  it("the new model unknown, out of capacity or at its own limit: the same settings on 1.1", async () => {
    for (const status of [404, 429, 503]) {
      const api = fakeApi({ status, body: { error: { message: "no", code: status === 404 ? "model_not_found" : "busy" } } }, { status: 201, body: created });
      const r = await createLiveSession("k", "offer", sessionFor, liveModels(), api.f);
      expect(r).toMatchObject({ ok: true, model: "gpt-live-1.1", passed: [{ model: "gpt-live-1.2", status }] });
      expect(api.asked.map((s) => s.model)).toEqual(["gpt-live-1.2", "gpt-live-1.1"]);
      expect(api.asked[1]).toMatchObject({ speech_eagerness: "low", store: false });
    }
  });

  it("a request the API found wrong in itself is not retried on another model", async () => {
    const api = fakeApi({ status: 400, body: { error: { message: "Invalid value: 'sometimes'.", code: "invalid_value" } } });
    const r = await createLiveSession("k", "offer", sessionFor, liveModels(), api.f);
    expect(r).toMatchObject({ ok: false, status: 400, code: "invalid_value" });
    expect(api.asked).toHaveLength(1);
  });

  it("both models refuse: the last refusal is what the browser hears", async () => {
    const api = fakeApi({ status: 503, body: { error: { message: "down" } } }, { status: 503, body: { error: { message: "still down" } } });
    const r = await createLiveSession("k", "offer", sessionFor, liveModels(), api.f);
    expect(r).toMatchObject({ ok: false, status: 503, error: "still down" });
  });

  it("which refusals count as the model's", () => {
    expect(modelUnavailable(404)).toBe(true);
    expect(modelUnavailable(400, "model_not_found")).toBe(true);
    expect(modelUnavailable(400, "invalid_value")).toBe(false);
    expect(modelUnavailable(401)).toBe(false);
  });
});

describe("which round a new voice connection serves first", () => {
  const conductor = (o: Partial<ConstructorParameters<typeof Conductor>[0]> = {}) =>
    new Conductor({ mode: "quick", lengthMin: 5, eventStartsAtMs: null, ...o } as ConstructorParameters<typeof Conductor>[0]);

  it("at the mic check: the plan's first spoken round", () => {
    const c = conductor();
    c.beginPreflight(Date.parse("2026-12-12T10:00:00Z"));
    expect(c.voiceRound()).toBe("loosen");
  });

  it("with proof mode the plan opens with a number check run by code: still Loosen up", () => {
    const c = conductor({ proof: true });
    c.beginPreflight(Date.parse("2026-12-12T10:00:00Z"));
    expect(c.voiceRound()).toBe("loosen");
  });

  it("the voice waits through a pause in every spoken round, and anywhere else", () => {
    for (const r of ["loosen", "game", "lockin"] as const) expect(eagernessFor(r)).toBe("low");
    expect(eagernessFor(null)).toBe("low");
    expect(eagernessFor("check1")).toBe("low");
  });
});
