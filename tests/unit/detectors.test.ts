import { describe, expect, it } from "vitest";
import { AiSpeechTracker, SpeechDetector, VAD_FRAME_SEC, type DetectorEvent, type EnergyFrame } from "@/lib/audio/detectors";
import { TurnTracker, type Measurement } from "@/lib/audio/turns";

const db = (x: number) => Math.pow(10, x / 20);

/** Build a timeline of 10 ms energy frames from (t → mic dB, ai dB) functions. */
function frames(from: number, to: number, mic: (t: number) => number, ai: (t: number) => number): EnergyFrame[] {
  const out: EnergyFrame[] = [];
  for (let i = Math.round(from * 100); i < Math.round(to * 100); i++) {
    const t = i / 100;
    out.push({ t, mic: db(mic(t)), ai: db(ai(t)), micPk: 0, aiPk: 0, micHit: -1, aiHit: -1 });
  }
  return out;
}

/** Drive all detectors the way the engine does: energy first, VAD frames interleaved in time order. */
function run(energy: EnergyFrame[], prob: (t: number) => number) {
  const ai = new AiSpeechTracker();
  const speech = new SpeechDetector();
  const turns = new TurnTracker(ai);
  const events: DetectorEvent[] = [];
  const measurements: Measurement[] = [];
  const emit = (es: DetectorEvent[]) => {
    for (const e of es) {
      events.push(e);
      measurements.push(...turns.push(e));
    }
  };
  let nextVad = energy[0].t;
  for (const f of energy) {
    speech.pushEnergy(f);
    emit(ai.push(f));
    // VAD frames lag the energy track a little, as they do in the browser.
    while (nextVad + VAD_FRAME_SEC + 0.04 <= f.t) {
      emit(speech.pushVad(nextVad, prob(nextVad + VAD_FRAME_SEC / 2)));
      nextVad += VAD_FRAME_SEC;
    }
  }
  return { events, measurements, ai };
}

const QUIET = -85;

describe("AiSpeechTracker", () => {
  it("finds the true end of a question, bridging short pauses and ignoring clicks", () => {
    const aiDb = (t: number) => {
      if (t >= 1.0 && t < 1.8) return -22;
      if (t >= 1.8 && t < 2.0) return QUIET; // a 200 ms pause between words
      if (t >= 2.0 && t < 2.5) return -24;
      if (t >= 2.5 && t < 2.62) return -50; // soft trailing "s", above the dynamic threshold
      if (t >= 3.4 && t < 3.43) return -15; // 30 ms click, too short to count
      return QUIET;
    };
    const { events, ai } = run(frames(0, 5, () => QUIET, aiDb), () => 0.01);
    expect(events.filter((e) => e.type === "ai_audio_start")).toHaveLength(1);
    const end = events.find((e) => e.type === "ai_audio_end");
    expect(end?.at).toBeCloseTo(2.62, 2);
    expect(ai.segments).toHaveLength(1);
  });
});

describe("SpeechDetector", () => {
  it("pins the onset with the energy track, not the 32 ms Silero grid", () => {
    const onset = 5.137;
    const micDb = (t: number) => (t >= onset && t < 6.4 ? (t < onset + 0.05 ? -40 : -24) : QUIET);
    const prob = (t: number) => (t >= onset + 0.04 && t < 6.4 ? 0.95 : 0.02);
    const { events } = run(frames(0, 8, micDb, () => QUIET), prob);
    const start = events.find((e) => e.type === "speech_start");
    expect(start).toBeDefined();
    // Energy frames are 10 ms; the onset lands in the frame that contains it.
    expect(Math.abs(start!.at - onset)).toBeLessThan(0.011);
    const end = events.find((e) => e.type === "speech_end");
    expect(Math.abs(end!.at - 6.4)).toBeLessThan(0.011);
  });

  it("raises the onset threshold above background noise", () => {
    const onset = 3.5;
    const noise = -50;
    const micDb = (t: number) => (t >= onset && t < 4.5 ? -26 : noise);
    const prob = (t: number) => (t >= onset + 0.02 && t < 4.5 ? 0.9 : 0.05);
    const { events } = run(frames(0, 6, micDb, () => QUIET), prob);
    const start = events.find((e) => e.type === "speech_start");
    expect(Math.abs(start!.at - onset)).toBeLessThan(0.011);
  });
});

describe("SpeechDetector in the real world", () => {
  it("ignores background talk that Silero hears as speech, then catches the user over it", () => {
    const onset = 6.2;
    // Café chatter at about -45 dB from t = 0, fluctuating; the user speaks at -26 dB.
    const babble = (t: number) => -45 + 4 * Math.sin(t * 9) + 2 * Math.sin(t * 23);
    const micDb = (t: number) => (t >= onset && t < 7.5 ? -26 : babble(t));
    const prob = (t: number) => (t >= 1 ? 0.85 : 0.1); // Silero says "speech" the whole time
    const { events } = run(frames(0, 9, micDb, () => QUIET), prob);
    const starts = events.filter((e) => e.type === "speech_start");
    expect(starts).toHaveLength(1);
    expect(Math.abs(starts[0].at - onset)).toBeLessThan(0.011);
  });

  it("starts the answer at a soft 'um' that comes just before it", () => {
    const um = 4.0; // a quiet 'um' (-38 dB), a 450 ms pause, then the answer
    const answer = 4.75;
    const micDb = (t: number) => (t >= um && t < um + 0.3 ? -38 : t >= answer && t < 6.2 ? -24 : QUIET);
    const prob = (t: number) => (t >= um && t < um + 0.3 ? 0.3 : t >= answer + 0.02 && t < 6.2 ? 0.95 : 0.02);
    const { events } = run(frames(0, 8, micDb, () => QUIET), prob);
    const start = events.find((e) => e.type === "speech_start");
    expect(Math.abs(start!.at - um)).toBeLessThan(0.011);
  });

  it("hears a fricative start ('f', 's') through low-frequency room noise", () => {
    const onset = 4.0; // "F..." for 110 ms at the noise level overall, but clear above 2.5 kHz
    const vowel = onset + 0.11;
    const noise = (t: number) => -42 + 1.2 * Math.sin(t * 37);
    const micDb = (t: number) => (t >= vowel && t < 5.2 ? -18 : noise(t));
    const hiDb = (t: number) => (t >= onset && t < 5.2 ? -40 : -62 + Math.sin(t * 29));
    const prob = (t: number) => (t >= vowel + 0.02 && t < 5.2 ? 0.95 : 0.02);
    const fs = frames(0, 7, micDb, () => QUIET).map((f) => ({ ...f, micHi: db(hiDb(f.t)) }));
    const { events } = run(fs, prob);
    const start = events.find((e) => e.type === "speech_start");
    expect(Math.abs(start!.at - onset)).toBeLessThan(0.021);
  });

  describe("a short first syllable over background talk", () => {
    // Shaped like a real recording: talk around the user 15 dB under their voice, a first syllable
    // whose loud part lasts 60 ms, a dip, then the rest of the answer.
    const onset = 6;
    const syllable = [-20.4, -15, -15.3, -14.3, -14.5, -14.3, -15.5, -18.9, -21.5, -24.3, -27.2, -27.7, -28.3, -30.2, -30.9];
    const babble = (t: number) => -34.5 + 1.5 * Math.sin(t * 31) + 1 * Math.sin(t * 77);
    const micDb = (t: number) => {
      const i = Math.round((t - onset) * 100);
      if (i >= 0 && i < syllable.length) return syllable[i];
      if (t >= onset + 0.24 && t < onset + 0.34) return -6.5;
      if (t >= onset + 0.34 && t < onset + 1.6) return -12;
      return babble(t);
    };
    // The energy frames start 2 ms into the timeline, so the answer starts at 6.002.
    const energy = frames(0, 9, micDb, () => QUIET).map((f) => ({ ...f, t: f.t + 0.002 }));
    const prob = (t: number) => (t >= 1 ? 0.95 : 0.1); // Silero hears the talk around them as speech

    /** The detector with its 32 ms frames starting `offset` seconds after the energy frames. */
    const startAt = (offset: number) => {
      const speech = new SpeechDetector();
      const starts: number[] = [];
      let nextVad = energy[0].t + offset;
      for (const f of energy) {
        speech.pushEnergy(f);
        while (nextVad + VAD_FRAME_SEC + 0.04 <= f.t) {
          for (const e of speech.pushVad(nextVad, prob(nextVad))) if (e.type === "speech_start") starts.push(e.at);
          nextVad += VAD_FRAME_SEC;
        }
      }
      return starts;
    };

    it("starts the answer at that syllable wherever the speech frames happen to fall", () => {
      for (let ms = 0; ms < 32; ms += 2) {
        const starts = startAt(ms / 1000);
        expect(starts, `frames offset by ${ms} ms`).toHaveLength(1);
        expect(Math.abs(starts[0] - (onset + 0.002)), `frames offset by ${ms} ms`).toBeLessThan(0.021);
      }
    });

    it("gives the same start when the two kinds of frame meet edge to edge, whatever the rounding", () => {
      for (let ms = 0; ms < 32; ms += 2) {
        const exact = startAt(ms / 1000);
        expect(startAt(ms / 1000 + 1e-9), `offset ${ms} ms, a hair late`).toEqual(exact);
        expect(startAt(ms / 1000 - 1e-9), `offset ${ms} ms, a hair early`).toEqual(exact);
      }
    });
  });

  it("does not pull in a burst from long before the answer", () => {
    const cough = 2.0;
    const answer = 3.5; // 1.3 s later: separate
    const micDb = (t: number) => (t >= cough && t < cough + 0.15 ? -30 : t >= answer && t < 5 ? -24 : QUIET);
    const prob = (t: number) => (t >= cough && t < cough + 0.15 ? 0.2 : t >= answer + 0.02 && t < 5 ? 0.95 : 0.02);
    const { events } = run(frames(0, 7, micDb, () => QUIET), prob);
    const start = events.find((e) => e.type === "speech_start");
    expect(Math.abs(start!.at - answer)).toBeLessThan(0.011);
  });
});

describe("TurnTracker", () => {
  it("measures response start from the end of AI audio to speech onset", () => {
    const aiDb = (t: number) => (t >= 1 && t < 3 ? -22 : QUIET);
    const micDb = (t: number) => (t >= 3.85 && t < 5 ? -25 : QUIET);
    const prob = (t: number) => (t >= 3.87 && t < 5 ? 0.9 : 0.02);
    const { measurements } = run(frames(0, 7, micDb, aiDb), prob);
    const r = measurements.find((m) => m.kind === "response");
    expect(r?.kind).toBe("response");
    if (r?.kind === "response") expect(r.seconds).toBeCloseTo(0.85, 1);
  });

  it("leaves out answers that start while the AI is still talking", () => {
    const aiDb = (t: number) => (t >= 1 && t < 3 ? -22 : QUIET);
    const micDb = (t: number) => (t >= 2.5 && t < 4 ? -25 : QUIET);
    const prob = (t: number) => (t >= 2.52 && t < 4 ? 0.9 : 0.02);
    const { measurements } = run(frames(0, 6, micDb, aiDb), prob);
    expect(measurements.some((m) => m.kind === "response")).toBe(false);
    expect(measurements.some((m) => m.kind === "interruption")).toBe(true);
  });

  it("a short sound over the voice's question doesn't turn the question into an 'mm-hm'", () => {
    // The voice asks for 3.5 s and the user makes a short sound over it (a breath, an "mm"); the voice
    // talks through it and ends with a short tail of its own. The answer after that is a response to the whole turn.
    const aiDb = (t: number) => ((t >= 1 && t < 4.5) || (t >= 5.1 && t < 5.6) ? -22 : QUIET);
    const micDb = (t: number) => ((t >= 2 && t < 2.7) || (t >= 7 && t < 9) ? -25 : QUIET);
    const prob = (t: number) => ((t >= 2.02 && t < 2.7) || (t >= 7.02 && t < 9) ? 0.9 : 0.02);
    const { measurements } = run(frames(0, 10, micDb, aiDb), prob);
    expect(measurements.some((m) => m.kind === "interruption")).toBe(true);
    const r = measurements.find((m) => m.kind === "response");
    if (r?.kind !== "response") throw new Error("the answer was not measured");
    expect(r.seconds).toBeCloseTo(1.4, 1);
    expect(r.aiStart).toBeCloseTo(1, 1);
  });

  it("a short 'mm-hm' after the user stops is still not a question", () => {
    const aiDb = (t: number) => (t >= 3.4 && t < 3.8 ? -22 : QUIET);
    const micDb = (t: number) => ((t >= 1 && t < 3) || (t >= 4.5 && t < 6) ? -25 : QUIET);
    const prob = (t: number) => ((t >= 1.02 && t < 3) || (t >= 4.52 && t < 6) ? 0.9 : 0.02);
    const { measurements } = run(frames(0, 7, micDb, aiDb), prob);
    expect(measurements.some((m) => m.kind === "response")).toBe(false);
  });

  it("separates the first sound ('mm') from the first real words", () => {
    const micDb = (t: number) => (t >= 1 && t < 2 ? -25 : QUIET);
    const prob = (t: number) => (t >= 1.02 && t < 2 ? 0.9 : 0.02);
    // A 0.3 s "mm" at +0.4 s, a pause, then words at +1.3 s.
    const aiDb = (t: number) => ((t >= 2.4 && t < 2.7) || (t >= 3.3 && t < 5) ? -22 : QUIET);
    const { measurements } = run(frames(0, 7, micDb, aiDb), prob);
    const fs = measurements.find((m) => m.kind === "first_sound");
    const fw = measurements.find((m) => m.kind === "first_words");
    if (fs?.kind === "first_sound") expect(fs.seconds).toBeCloseTo(0.4, 1);
    else throw new Error("no first sound");
    if (fw?.kind === "first_words") expect(fw.seconds).toBeCloseTo(1.3, 1);
    else throw new Error("no first words");
  });

  it("measures how long the voice keeps talking after the user cuts in", () => {
    const aiDb = (t: number) => (t >= 1 && t < 3.4 ? -22 : QUIET); // keeps going 0.9 s after the cut-in
    const micDb = (t: number) => (t >= 2.5 && t < 4 ? -25 : QUIET);
    const prob = (t: number) => (t >= 2.52 && t < 4 ? 0.9 : 0.02);
    const { measurements } = run(frames(0, 6, micDb, aiDb), prob);
    const y = measurements.find((m) => m.kind === "yield");
    expect(y?.kind).toBe("yield");
    if (y?.kind === "yield") expect(y.seconds).toBeCloseTo(0.9, 1);
  });

  it("measures time to first sound even when the AI answers before speech end is confirmed", () => {
    const micDb = (t: number) => (t >= 1 && t < 2 ? -25 : QUIET);
    const prob = (t: number) => (t >= 1.02 && t < 2 ? 0.9 : 0.02);
    const aiDb = (t: number) => (t >= 2.3 && t < 4 ? -22 : QUIET); // 300 ms after the user stops
    const { measurements } = run(frames(0, 6, micDb, aiDb), prob);
    const fs = measurements.find((m) => m.kind === "first_sound");
    expect(fs?.kind).toBe("first_sound");
    if (fs?.kind === "first_sound") expect(fs.seconds).toBeCloseTo(0.3, 1);
  });
});
