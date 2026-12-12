import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Conductor, GRACE_SEC, VOICE_FINISH_SEC, type Effect, type TickInput } from "@/lib/conductor/conductor";
import { GATE_SCENARIOS, simulate } from "@/lib/conductor/simulate";

const WALL = Date.UTC(2026, 10, 28, 14, 0, 0);
const quiet = { speaking: false, lastStart: null, lastEnd: null };
const at = (mono: number, extra: Partial<TickInput> = {}): TickInput => ({ mono, wallMs: WALL + mono * 1000, userSpeaking: false, ai: quiet, ...extra });

/** Run a conductor tick by tick from `from` to `to` (seconds), collecting effects. */
function run(c: Conductor, from: number, to: number, extra: (t: number) => Partial<TickInput> = () => ({})) {
  const effects: { t: number; e: Effect }[] = [];
  for (let t = from; t <= to && c.phase !== "done"; t = Math.round((t + 0.1) * 10) / 10) {
    for (const e of c.tick(at(t, extra(t)))) effects.push({ t, e });
  }
  return effects;
}

function started(opts: ConstructorParameters<typeof Conductor>[0]) {
  const c = new Conductor(opts);
  c.beginPreflight();
  c.startCountdown(0);
  return c;
}

describe("Conductor", () => {
  it("connects the voice muted once the mic check hears the user, then unmutes at round 1", () => {
    const c = new Conductor({ mode: "quick", lengthMin: 5, eventStartsAtMs: null });
    expect(c.beginPreflight()).toEqual([{ type: "set_voice_input", muted: true }]);
    expect(c.heardUser()).toEqual([{ type: "connect_voice" }]);
    expect(c.heardUser()).toEqual([]);
    expect(c.startCountdown(0)).toEqual([]);
    const fx = run(c, 0, 3.1).map((x) => x.e.type);
    expect(fx).toEqual(["set_voice_input", "chime", "start_round"]);
  });

  it("lets the voice go during a long Speed round and reconnects 10 s before Game speed", () => {
    const c = started({ mode: "interview", lengthMin: 10, eventStartsAtMs: null });
    const fx = run(c, 0, 700).filter((x) => x.e.type === "connect_voice" || x.e.type === "release_voice").map((x) => [x.t, x.e.type]);
    // Speed runs 153–273: released at its start, back at 263.
    expect(fx).toEqual([
      [153, "release_voice"],
      [263, "connect_voice"],
    ]);
  });

  it("connects at the countdown if the mic check never heard the user", () => {
    const c = new Conductor({ mode: "quick", lengthMin: 5, eventStartsAtMs: null });
    c.beginPreflight();
    expect(c.startCountdown(0)).toEqual([{ type: "connect_voice" }]);
  });

  it("never connects a voice for an extra speed round", () => {
    const c = new Conductor({ mode: "quick", lengthMin: 5, eventStartsAtMs: null, only: { round: "speed", sec: 120 } });
    c.beginPreflight();
    expect(c.heardUser()).toEqual([]);
    expect(c.startCountdown(0)).toEqual([]);
    const fx = run(c, 0, 200).filter((x) => x.e.type === "connect_voice");
    expect(fx).toEqual([]);
  });

  it("lets the voice go after 20 s of pause and brings it back on resume", () => {
    const c = started({ mode: "interview", lengthMin: 10, eventStartsAtMs: null });
    run(c, 0, 40);
    c.pause(40);
    const during = run(c, 40.1, 70).filter((x) => x.e.type === "release_voice").map((x) => x.t);
    expect(during).toEqual([60]);
    // Connect comes before the resumed round, so its instructions queue on the new voice.
    expect(c.resume(70).map((e) => e.type)).toEqual(["paused", "duck_ai", "set_voice_input", "connect_voice", "start_round"]);
    expect(run(c, 70.1, 71).filter((x) => x.e.type === "connect_voice")).toEqual([]);
  });

  it("skipping out of a Speed round connects the voice before Game speed starts", () => {
    const c = started({ mode: "interview", lengthMin: 10, eventStartsAtMs: null });
    run(c, 0, 170);
    expect(c.voiceOn).toBe(false);
    expect(c.skip(170).map((e) => e.type)).toEqual(["connect_voice", "chime", "start_round"]);
  });

  it("waits for the user to finish a sentence before the next round (up to 4 s), and the end doesn't move", () => {
    const c = started({ mode: "interview", lengthMin: 10, eventStartsAtMs: null });
    // Loosen up ends at 153. The user talks from 151 to 155.
    const fx = run(c, 0, 160, (t) => ({ userSpeaking: t >= 151 && t < 155 }));
    const second = fx.find((x) => x.e.type === "start_round" && (x.e as Extract<Effect, { type: "start_round" }>).index === 1)!;
    expect(second.t).toBe(155);
    expect(c.schedule[1].start).toBe(155);
    expect(c.endAt).toBe(603);
  });

  it("moves on after 4 s even if the user keeps talking", () => {
    const c = started({ mode: "interview", lengthMin: 10, eventStartsAtMs: null });
    const fx = run(c, 0, 165, (t) => ({ userSpeaking: t >= 150 }));
    const second = fx.find((x) => x.e.type === "start_round" && (x.e as Extract<Effect, { type: "start_round" }>).index === 1)!;
    expect(second.t).toBe(157);
  });

  it("skipping Game speed keeps Lock in at its planned length and finishes early", () => {
    const c = started({ mode: "interview", lengthMin: 10, eventStartsAtMs: null });
    run(c, 0, 300);
    expect(c.schedule[c.index].id).toBe("game");
    c.skip(300);
    expect(c.schedule[c.index].id).toBe("lockin");
    expect(c.schedule[c.index].durationSec).toBe(90);
    expect(c.endAt).toBe(390);
    const fin = run(c, 300.1, 420).find((x) => x.e.type === "finished")!.e as Extract<Effect, { type: "finished" }>;
    expect(fin.reason).toBe("wrapped_up");
    expect(fin.at).toBeLessThan(390 + GRACE_SEC);
  });

  it("skipping Loosen up shares its time with the rounds after it, Lock in excepted", () => {
    const c = started({ mode: "interview", lengthMin: 10, eventStartsAtMs: null });
    run(c, 0, 30);
    c.skip(30);
    const left = c.schedule.slice(c.index);
    expect(left.map((r) => r.id)).toEqual(["speed", "game", "lockin"]);
    expect(left[2].durationSec).toBe(90);
    expect(left[2].end).toBe(603);
    expect(left[0].durationSec + left[1].durationSec).toBeCloseTo(603 - 30 - 90, 5);
  });

  it("Finish in the last round closes now, as a wrap-up rather than an early end", () => {
    const c = started({ mode: "quick", lengthMin: 5, eventStartsAtMs: null });
    run(c, 0, 270);
    expect(c.schedule[c.index].id).toBe("lockin");
    c.skip(270);
    const fin = run(c, 270.1, 300).find((x) => x.e.type === "finished")!.e as Extract<Effect, { type: "finished" }>;
    expect(fin.reason).toBe("wrapped_up");
  });

  it("wraps up early: Lock in starts now and the session ends after it", () => {
    const c = started({ mode: "interview", lengthMin: 10, eventStartsAtMs: null });
    run(c, 0, 450);
    const fx = c.wrapUp(450);
    expect(fx.map((e) => e.type)).toEqual(["chime", "start_round"]);
    const s = fx[1] as Extract<Effect, { type: "start_round" }>;
    expect(s.round.id).toBe("lockin");
    expect(s.round.end - s.round.start).toBeCloseTo(90, 5);
    expect(c.endAt).toBeCloseTo(540, 5);
    const rest = run(c, 450.1, 700);
    const fin = rest.find((x) => x.e.type === "finished")!.e as Extract<Effect, { type: "finished" }>;
    expect(fin.reason).toBe("wrapped_up");
    expect(fin.at).toBeLessThanOrEqual(540 + GRACE_SEC);
    expect(fin.at).toBeGreaterThan(530);
  });

  it("proof mode: the voice joins 10 s before Loosen up, not for the number check, and leaves for the last check", () => {
    const c = new Conductor({ mode: "interview", lengthMin: 10, eventStartsAtMs: null, proof: true });
    c.beginPreflight();
    // The mic check must not wait for a voice that joins later.
    expect(c.voiceAtStart).toBe(false);
    expect(c.needsVoice).toBe(true);
    expect(c.heardUser()).toEqual([]);
    expect(c.startCountdown(0)).toEqual([]);
    const fx = run(c, 0, 800);
    const rounds = fx.filter((x) => x.e.type === "start_round").map((x) => (x.e as Extract<Effect, { type: "start_round" }>).round.id);
    expect(rounds).toEqual(["check1", "loosen", "speed", "game", "lockin", "check2"]);
    const voice = fx.filter((x) => x.e.type === "connect_voice" || x.e.type === "release_voice").map((x) => [x.t, x.e.type]);
    // check1 3–63, loosen 63–213, speed 213–333, game 333–573, lockin 573–663, check2 663–723.
    expect(voice).toEqual([
      [53, "connect_voice"],
      [213, "release_voice"],
      [323, "connect_voice"],
      [663, "release_voice"],
    ]);
    const fin = fx.find((x) => x.e.type === "finished")!.e as Extract<Effect, { type: "finished" }>;
    expect(fin.plannedEnd).toBeCloseTo(723, 5);
    expect(fin.at - fin.plannedEnd).toBeLessThanOrEqual(GRACE_SEC);
    expect(fx.some((x) => x.e.type === "say_closing")).toBe(true);
  });

  it("a rest session never connects a voice, has no closing line, and ends on time", () => {
    const c = new Conductor({ mode: "interview", lengthMin: 5, eventStartsAtMs: null, rest: true });
    c.beginPreflight();
    expect(c.heardUser()).toEqual([]);
    expect(c.startCountdown(0)).toEqual([]);
    const fx = run(c, 0, 500);
    expect(fx.filter((x) => x.e.type === "connect_voice")).toEqual([]);
    expect(fx.filter((x) => x.e.type === "say_closing")).toEqual([]);
    const rounds = fx.filter((x) => x.e.type === "start_round").map((x) => (x.e as Extract<Effect, { type: "start_round" }>).round.id);
    expect(rounds).toEqual(["check1", "rest", "check2"]);
    const fin = fx.find((x) => x.e.type === "finished")!.e as Extract<Effect, { type: "finished" }>;
    expect(fin.reason).toBe("time");
    expect(Math.abs(fin.at - fin.plannedEnd)).toBeLessThanOrEqual(0.2);
  });

  it("wrap up with proof mode: Lock in starts now and the second check still follows", () => {
    const c = new Conductor({ mode: "interview", lengthMin: 10, eventStartsAtMs: null, proof: true });
    c.beginPreflight();
    c.startCountdown(0);
    run(c, 0, 500);
    const fx = c.wrapUp(500);
    const s = fx.find((e) => e.type === "start_round") as Extract<Effect, { type: "start_round" }>;
    expect(s.round.id).toBe("lockin");
    expect(c.schedule.slice(c.index).map((r) => r.id)).toEqual(["lockin", "check2"]);
    expect(c.endAt).toBeCloseTo(500 + 90 + 60, 5);
    const rest = run(c, 500.1, 800);
    expect(rest.filter((x) => x.e.type === "start_round").map((x) => (x.e as Extract<Effect, { type: "start_round" }>).round.id)).toEqual(["check2"]);
    const fin = rest.find((x) => x.e.type === "finished")!.e as Extract<Effect, { type: "finished" }>;
    expect(fin.reason).toBe("wrapped_up");
  });

  it("hands over early once a round's last exchange is done: the next round takes the time, the end doesn't move", () => {
    const c = started({ mode: "quick", lengthMin: 5, eventStartsAtMs: null });
    run(c, 0, 5);
    const game = () => c.schedule.find((r) => r.id === "game")!;
    run(c, 5.1, game().end - 20);
    const { end: gameEnd } = game();
    const lockEnd = c.schedule.find((r) => r.id === "lockin")!.end;
    const endAt = c.endAt;
    // Too early: only in a round's last seconds.
    expect(c.advance(gameEnd - 16)).toEqual([]);
    run(c, game().end - 19.9, gameEnd - 6);
    const fx = c.advance(gameEnd - 6);
    expect(fx.map((e) => e.type)).toEqual(["chime", "start_round"]);
    const s = fx.find((e) => e.type === "start_round") as Extract<Effect, { type: "start_round" }>;
    expect(s.round.id).toBe("lockin");
    expect(s.round.start).toBeCloseTo(gameEnd - 6, 5);
    expect(s.round.end).toBeCloseTo(lockEnd, 5);
    expect(c.endAt).toBe(endAt);
    // Lock in is the last round: nothing to hand over to.
    expect(c.advance(lockEnd - 5)).toEqual([]);
    const fin = run(c, gameEnd - 5.9, 400).find((x) => x.e.type === "finished")!.e as Extract<Effect, { type: "finished" }>;
    expect(fin.reason).toBe("time");
    expect(fin.plannedEnd).toBe(endAt);
    expect(fin.at - fin.plannedEnd).toBeLessThanOrEqual(GRACE_SEC);
  });

  it("closes once Lock in's reflection is done: the closing line now, ended as done, not as wrapped up", () => {
    const c = started({ mode: "quick", lengthMin: 5, eventStartsAtMs: null });
    run(c, 0, 5);
    const lock = () => c.schedule.find((r) => r.id === "lockin")!;
    run(c, 5.1, lock().start + 20);
    expect(c.schedule[c.index].id).toBe("lockin");
    const endAt = c.endAt;
    const t = lock().start + 20.1;
    expect(c.finishLockIn(t)).toBe(true);
    expect(c.phase).toBe("closing");
    const fx = run(c, t, t + 12);
    expect(fx.map((x) => x.e.type)).toContain("say_closing");
    expect(fx.find((x) => x.e.type === "say_closing")!.t).toBeLessThan(t + 0.2);
    const fin = fx.find((x) => x.e.type === "finished")!.e as Extract<Effect, { type: "finished" }>;
    expect(fin.reason).toBe("lockin_done");
    expect(fin.at).toBeLessThan(endAt);
    expect(fx.filter((x) => x.e.type === "chime").map((x) => (x.e as Extract<Effect, { type: "chime" }>).kind)).toEqual(["end"]);
  });

  it("doesn't close Lock in early when it isn't the last round, while paused, or with the closing line moments away", () => {
    const proof = new Conductor({ mode: "interview", lengthMin: 10, eventStartsAtMs: null, proof: true });
    proof.beginPreflight();
    proof.startCountdown(0);
    run(proof, 0, 5);
    const pl = () => proof.schedule.find((r) => r.id === "lockin")!;
    run(proof, 5.1, pl().start + 20);
    expect(proof.finishLockIn(pl().start + 20.1)).toBe(false);
    expect(proof.phase).toBe("round");
    const c = started({ mode: "quick", lengthMin: 5, eventStartsAtMs: null });
    run(c, 0, 5);
    const lock = () => c.schedule.find((r) => r.id === "lockin")!;
    run(c, 5.1, lock().start + 10);
    c.pause(lock().start + 10);
    expect(c.finishLockIn(lock().start + 11)).toBe(false);
    c.resume(lock().start + 12);
    run(c, lock().start + 12, c.closingAt - 2);
    expect(c.finishLockIn(c.closingAt - 1.9)).toBe(false);
    expect(c.phase).toBe("round");
    // Not before Lock in.
    const g = started({ mode: "quick", lengthMin: 5, eventStartsAtMs: null });
    run(g, 0, 100);
    expect(g.finishLockIn(100.1)).toBe(false);
  });

  it("never hands over early into a number check, or while paused", () => {
    const c = new Conductor({ mode: "interview", lengthMin: 10, eventStartsAtMs: null, proof: true });
    c.beginPreflight();
    c.startCountdown(0);
    run(c, 0, 5);
    const lock = () => c.schedule.find((r) => r.id === "lockin")!;
    run(c, 5.1, lock().end - 5);
    expect(c.schedule[c.index].id).toBe("lockin");
    expect(c.advance(lock().end - 5)).toEqual([]);
    const c2 = started({ mode: "quick", lengthMin: 5, eventStartsAtMs: null });
    run(c2, 0, 5);
    const game = c2.schedule.find((r) => r.id === "game")!;
    run(c2, 5.1, game.end - 8);
    c2.pause(game.end - 8);
    expect(c2.advance(game.end - 7)).toEqual([]);
  });

  it("wrap up does nothing once Lock in has started", () => {
    const c = started({ mode: "interview", lengthMin: 10, eventStartsAtMs: null });
    run(c, 0, 530);
    expect(c.wrapUp(530)).toEqual([]);
  });

  it("starts each round on schedule and closes on time", () => {
    const c = started({ mode: "interview", lengthMin: 10, eventStartsAtMs: null });
    const fx = run(c, 0, 700);
    const rounds = fx.filter((x) => x.e.type === "start_round").map((x) => [x.t, (x.e as Extract<Effect, { type: "start_round" }>).round.id]);
    expect(rounds).toEqual([
      [3, "loosen"],
      [153, "speed"],
      [273, "game"],
      [513, "lockin"],
    ]);
    const said = fx.find((x) => x.e.type === "say_closing")!;
    expect(said.t).toBeCloseTo(603 - 7, 5);
    const fin = fx.find((x) => x.e.type === "finished")!.e as Extract<Effect, { type: "finished" }>;
    // The voice never spoke here, so the line is "overdue" after 8 s: within the grace.
    expect(fin.at - fin.plannedEnd).toBeLessThanOrEqual(GRACE_SEC);
  });

  it("waits for a user mid-sentence, but never past the hard deadline", () => {
    const c = started({ mode: "quick", lengthMin: 5, eventStartsAtMs: null });
    const fx = run(c, 0, 400, () => ({ userSpeaking: true }));
    const fin = fx.find((x) => x.e.type === "finished")!.e as Extract<Effect, { type: "finished" }>;
    expect(fin.at).toBeLessThanOrEqual(fin.plannedEnd + GRACE_SEC + 0.1);
    const said = fx.find((x) => x.e.type === "say_closing")!;
    expect(said.t).toBeCloseTo(303 + GRACE_SEC - 7, 1);
  });

  it("lets the voice finish the sentence it is in before the closing line", () => {
    const c = started({ mode: "quick", lengthMin: 5, eventStartsAtMs: null });
    // The voice is reflecting back Lock in's points from 294 to 298.2; the line is due at 296.
    const voice = (t: number) => ({ ai: { speaking: t >= 294 && t < 298.2, lastStart: t >= 294 ? 294 : null, lastEnd: t >= 298.2 ? 298.2 : null } });
    const fx = run(c, 0, 400, voice);
    const said = fx.find((x) => x.e.type === "say_closing")!;
    expect(said.t).toBeCloseTo(298.2, 1);
  });

  it("doesn't wait long for a voice that keeps talking: the line still ends about on time", () => {
    const c = started({ mode: "quick", lengthMin: 5, eventStartsAtMs: null });
    const voice = (t: number) => ({ ai: { speaking: t >= 290, lastStart: t >= 290 ? 290 : null, lastEnd: null } });
    const fx = run(c, 0, 400, voice);
    const said = fx.find((x) => x.e.type === "say_closing")!;
    expect(said.t).toBeCloseTo(296 + VOICE_FINISH_SEC, 1);
    expect(said.t).toBeLessThanOrEqual(303 - 3);
    const fin = fx.find((x) => x.e.type === "finished")!.e as Extract<Effect, { type: "finished" }>;
    expect(fin.at).toBeLessThanOrEqual(fin.plannedEnd + GRACE_SEC);
  });

  it("doesn't wait for the voice when the user ends the session or a number check is the last round", () => {
    const c = started({ mode: "quick", lengthMin: 5, eventStartsAtMs: null });
    const talking = { ai: { speaking: true, lastStart: 280, lastEnd: null } };
    run(c, 0, 285, (t) => (t >= 280 ? talking : {}));
    c.endNow(285.1);
    expect(c.tick(at(285.2, talking)).some((e) => e.type === "say_closing")).toBe(true);

    // A number check ends the session by code: a clip that happens to be playing doesn't hold the line.
    const p = started({ mode: "quick", lengthMin: 5, eventStartsAtMs: null, proof: true });
    const fx = run(p, 0, 600, () => ({ ai: { speaking: true, lastStart: 0, lastEnd: null } }));
    const last = fx.filter((x) => x.e.type === "start_round").map((x) => (x.e as Extract<Effect, { type: "start_round" }>).round.id).pop();
    expect(last).toBe("check2");
    const said = fx.find((x) => x.e.type === "say_closing")!;
    const fin = fx.find((x) => x.e.type === "finished")!.e as Extract<Effect, { type: "finished" }>;
    expect(said.t).toBeCloseTo(fin.plannedEnd - 7, 1);
  });

  it("closes as soon as the closing line has been spoken", () => {
    const c = started({ mode: "quick", lengthMin: 5, eventStartsAtMs: null });
    let saidAt: number | null = null;
    const fx = run(c, 0, 400, (t) => {
      if (saidAt === null) return {};
      const start = saidAt + 1;
      const end = saidAt + 5;
      return { ai: { speaking: t >= start && t < end, lastStart: t >= start ? start : null, lastEnd: t >= end ? end : null } };
    });
    saidAt = null;
    // Re-run deterministically, catching the say_closing time on the way.
    const c2 = started({ mode: "quick", lengthMin: 5, eventStartsAtMs: null });
    const fx2: { t: number; e: Effect }[] = [];
    for (let t = 0; t <= 400 && c2.phase !== "done"; t = Math.round((t + 0.1) * 10) / 10) {
      const ai =
        saidAt === null
          ? quiet
          : { speaking: t >= saidAt + 1 && t < saidAt + 5, lastStart: t >= saidAt + 1 ? saidAt + 1 : null, lastEnd: t >= saidAt + 5 ? saidAt + 5 : null };
      for (const e of c2.tick(at(t, { ai }))) {
        fx2.push({ t, e });
        if (e.type === "say_closing") saidAt = t;
      }
    }
    expect(fx.length).toBeGreaterThan(0);
    const fin = fx2.find((x) => x.e.type === "finished")!;
    expect(fin.t).toBeCloseTo(saidAt! + 5, 1);
  });

  it("keeps the end time through a pause, sharing the time left", () => {
    const c = started({ mode: "interview", lengthMin: 10, eventStartsAtMs: null });
    run(c, 0, 60);
    c.pause(60);
    run(c, 60.1, 150);
    const fx = c.resume(150);
    expect(fx.map((e) => e.type)).toContain("start_round");
    expect(c.schedule[c.schedule.length - 1].end).toBeCloseTo(603, 5);
    const ids = c.schedule.map((r) => r.id);
    expect(ids[ids.length - 1]).toBe("lockin");
  });

  it("closes at once when the phone wakes after the deadline", () => {
    const c = started({ mode: "quick", lengthMin: 5, eventStartsAtMs: null });
    run(c, 0, 100);
    // Monotonic time stood still for 400 s of wall time.
    const fx = c.tick({ mono: 100.1, wallMs: WALL + 500_000, userSpeaking: false, ai: quiet });
    fx.push(...c.tick({ mono: 100.2, wallMs: WALL + 500_100, userSpeaking: false, ai: quiet }));
    const fin = fx.find((e) => e.type === "finished") as Extract<Effect, { type: "finished" }>;
    expect(fin.reason).toBe("wall_clock");
  });

  it("ends early when the user taps End", () => {
    const c = started({ mode: "exam", lengthMin: 10, eventStartsAtMs: null });
    run(c, 0, 50);
    c.endNow(50);
    const fx = run(c, 50.1, 80);
    const fin = fx.find((x) => x.e.type === "finished")!.e as Extract<Effect, { type: "finished" }>;
    expect(fin.reason).toBe("user_ended");
    expect(fin.at).toBeLessThanOrEqual(50 + 9.1);
  });
});

describe("20 simulated sessions end within 10 s of plan", () => {
  const results = GATE_SCENARIOS.map(simulate);
  if (process.env.SIM_OUT) writeFileSync(process.env.SIM_OUT, JSON.stringify(results, null, 2));
  if (process.env.SIM_TABLE) {
    console.table(
      results.map((r) => ({
        session: r.scenario.name,
        plan: `${r.planKind} ${r.plannedSec}s`,
        ended: r.endedSec.toFixed(1),
        offset: r.offsetSec.toFixed(1),
        scheduled: r.scheduledSec.toFixed(0),
        beforeEvent: r.beforeEventSec === null ? "—" : r.beforeEventSec.toFixed(0),
        reason: r.reason,
      })),
    );
  }
  for (const r of results) {
    it(r.scenario.name, () => {
      // Never late; on time against the schedule (a skip to Lock in may finish it early, on purpose).
      expect(r.offsetSec).toBeLessThanOrEqual(10);
      expect(Math.abs(r.endedSec - r.scheduledSec)).toBeLessThanOrEqual(10);
      if (r.scenario.skipAt === undefined) expect(Math.abs(r.offsetSec)).toBeLessThanOrEqual(10);
      if (r.beforeEventSec !== null) expect(r.beforeEventSec).toBeGreaterThanOrEqual(180 - 10);
      // Every planned round ran (pauses and skips may drop or skip some).
      if (!r.scenario.pause && r.scenario.skipAt === undefined) expect(r.roundsStarted).toEqual(r.rounds.map((x) => x.split(":")[0]));
    });
  }
  it("covers every mode and length", () => {
    expect(new Set(results.map((r) => r.scenario.mode)).size).toBe(4);
    expect(new Set(results.map((r) => r.scenario.lengthMin)).size).toBe(3);
    expect(results).toHaveLength(20);
  });
});
