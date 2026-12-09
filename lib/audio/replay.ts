import { AiSpeechTracker, SpeechDetector, VAD_FRAME_SEC, type AiTrackerOptions, type DetectorEvent, type EnergyFrame, type SpeechDetectorOptions } from "./detectors";
import { TurnTracker, type Measurement } from "./turns";

/**
 * Replays a recorded analyzer trace (10 ms energy frames + Silero
 * probabilities) through the same detectors the browser runs. The detectors
 * are pure, so a replay gives the same answer as the live session did, and
 * tuning can be checked in milliseconds instead of re-recording.
 */

export interface Trace {
  /** [t, micRms, aiRms, micHiRms?] per 10 ms frame. */
  frames: number[][];
  /** [t, p] per 32 ms Silero frame. */
  vad: number[][];
}

export interface ReplayOptions {
  speech?: Partial<SpeechDetectorOptions>;
  ai?: Partial<AiTrackerOptions>;
  /** How far the VAD runs behind the energy track (inference + message lag). */
  vadLagSec?: number;
}

export function replay(trace: Trace, opts: ReplayOptions = {}): { events: DetectorEvent[]; measurements: Measurement[] } {
  const ai = new AiSpeechTracker(opts.ai);
  const speech = new SpeechDetector(opts.speech);
  const turns = new TurnTracker(ai);
  const events: DetectorEvent[] = [];
  const measurements: Measurement[] = [];
  const emit = (es: DetectorEvent[]) => {
    for (const e of es) {
      events.push(e);
      measurements.push(...turns.push(e));
    }
  };
  const lag = opts.vadLagSec ?? 0.04;
  let v = 0;
  for (const [t, mic, aiRms, micHi] of trace.frames) {
    const f: EnergyFrame = { t, mic, micHi, ai: aiRms, micPk: 0, aiPk: 0, micHit: -1, aiHit: -1 };
    speech.pushEnergy(f);
    emit(ai.push(f));
    while (v < trace.vad.length && trace.vad[v][0] + VAD_FRAME_SEC + lag <= t) {
      emit(speech.pushVad(trace.vad[v][0], trace.vad[v][1]));
      v++;
    }
  }
  return { events, measurements };
}

export interface TruthCase {
  id: number;
  trueOnset: number;
  trueAiEnd: number;
  trueResponse: number;
  noise: string;
}

export interface ScoredCase extends TruthCase {
  measured: number | null;
  errorMs: number | null;
  onsetErrorMs: number | null;
  aiEndErrorMs: number | null;
}

/** Match each known case to the response measured nearest its true onset. */
export function scoreCases(cases: TruthCase[], measurements: Measurement[]): ScoredCase[] {
  return cases.map((c) => {
    const m = measurements.find((x) => x.kind === "response" && Math.abs(x.onset - c.trueOnset) < 0.6) as
      | Extract<Measurement, { kind: "response" }>
      | undefined;
    const ms = (x: number) => Math.round(x * 1000);
    return {
      ...c,
      measured: m?.seconds ?? null,
      errorMs: m ? ms(m.seconds - c.trueResponse) : null,
      onsetErrorMs: m ? ms(m.onset - c.trueOnset) : null,
      aiEndErrorMs: m ? ms(m.aiEnd - c.trueAiEnd) : null,
    };
  });
}
