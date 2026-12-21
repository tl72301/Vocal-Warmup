/**
 * Is the timing rig itself sound? The timing suite compares the app's
 * measurement with a ground truth built from two things it takes on trust: that
 * the recorded microphone and the audio clock stay in step for the whole run,
 * and that the partner's channel carries sound. On a machine that can't keep
 * real time (a CPU quota, a starved audio thread) the first breaks; without a
 * working loopback the second does. Either way the "truth" is wrong, and a
 * failed case says nothing about the detectors.
 *
 * These checks look at the rig's own evidence (a second sync burst at the end
 * of the recording, the audio clock against the real one, the markers on the
 * partner's channel) and say so in plain words. A run with rig problems is a
 * setup failure: no verdict on the 150 ms target, which stays where it is.
 */

import { replay, type Trace } from "@/lib/audio/replay";

/** The end marker may land this far from where the first burst predicts. One 10 ms analyser frame is the unit; this allows two and a bit. */
export const MIC_DRIFT_LIMIT_MS = 25;
/** Real time the audio clock may fail to count over a run before the run is called starved. */
export const AUDIO_LOST_LIMIT_MS = 100;
/** A sync burst is 60 ms of tone: loud samples for about that long, after quiet. */
const BURST_MAX_MS = 110;
const BURST_QUIET_BEFORE_SEC = 0.5;
const CLUSTER_GAP_SEC = 0.15;

export interface Marker {
  /** Audio-clock time of the burst's first loud sample. */
  at: number;
  lengthMs: number;
}

/**
 * The end burst among the microphone's loud samples (`hits`: audio-clock times, ascending): the
 * last loud thing in the recording, short, with quiet before it. Speech is loud too, but it lasts
 * longer: if the last loud stretch isn't burst-shaped the marker never arrived.
 */
export function endMarker(hits: readonly number[]): Marker | null {
  if (!hits.length) return null;
  let first = hits.length - 1;
  while (first > 0 && hits[first] - hits[first - 1] <= CLUSTER_GAP_SEC) first--;
  const at = hits[first];
  const lengthMs = (hits[hits.length - 1] - at) * 1000;
  if (lengthMs > BURST_MAX_MS) return null;
  if (first > 0 && at - hits[first - 1] < BURST_QUIET_BEFORE_SEC) return null;
  return { at, lengthMs };
}

export interface ClockStats {
  /** Seconds of audio clock per second of real time over the run (1 = in step). */
  audioPerWall: number;
  /** Real time the audio clock didn't count, in ms (positive: the audio clock fell behind). */
  lostMs: number;
  /** The longest single stretch in which it fell behind, in ms. */
  worstStallMs: number;
  spanSec: number;
}

/** `samples`: [real seconds, audio-clock seconds], taken together, in order. */
export function clockStats(samples: readonly (readonly [number, number])[]): ClockStats | null {
  if (samples.length < 2) return null;
  const [w0, a0] = samples[0];
  const [w1, a1] = samples[samples.length - 1];
  const wall = w1 - w0;
  if (wall <= 0) return null;
  let worst = 0;
  for (let i = 1; i < samples.length; i++) {
    const behind = samples[i][0] - samples[i - 1][0] - (samples[i][1] - samples[i - 1][1]);
    if (behind > worst) worst = behind;
  }
  return { audioPerWall: (a1 - a0) / wall, lostMs: (wall - (a1 - a0)) * 1000, worstStallMs: worst * 1000, spanSec: wall };
}

export interface RigEvidence {
  mode: "direct" | "webrtc";
  /** The first sync burst arrived on the microphone. */
  syncFound: boolean;
  /** Where the end burst was expected on the audio clock, from the first burst alone. */
  endExpected: number | null;
  end: Marker | null;
  clock: ClockStats | null;
  /** WebRTC only: the loopback connected, how many calibration clicks came back, and the cases whose marker never arrived. */
  loopbackState?: string;
  calibrationHeard?: number;
  calibrationSent?: number;
  markersMissing?: number[];
}

export interface RigReport {
  ok: boolean;
  /** Plain sentences: what is wrong with the rig, most basic first. Empty when it is sound. */
  problems: string[];
  /** End marker's arrival against the first burst's prediction, in ms (negative: the recording ran ahead of the audio clock). */
  micDriftMs: number | null;
  clock: ClockStats | null;
}

const ms = (x: number) => `${Math.round(x)} ms`;

export function rigReport(e: RigEvidence): RigReport {
  const problems: string[] = [];
  const micDriftMs = e.end && e.endExpected !== null ? (e.end.at - e.endExpected) * 1000 : null;

  if (e.mode === "webrtc") {
    if (e.loopbackState && e.loopbackState !== "connected") {
      problems.push(`The WebRTC loopback did not connect (state: ${e.loopbackState}), so the partner's channel carries nothing.`);
    } else if (e.calibrationSent && (e.calibrationHeard ?? 0) === 0) {
      problems.push(`The WebRTC loopback is silent: none of ${e.calibrationSent} calibration clicks arrived on the partner's channel.`);
    } else if (e.calibrationSent && (e.calibrationHeard ?? 0) < 2) {
      problems.push(`The WebRTC loopback is dropping sound: only ${e.calibrationHeard} of ${e.calibrationSent} calibration clicks arrived, too few to measure its delay.`);
    }
    // Without a partner's channel the run stops before the microphone is opened: nothing more to say.
    if (problems.length) return { ok: false, problems, micDriftMs: null, clock: e.clock };
    if (e.markersMissing?.length) {
      problems.push(`No marker arrived on the partner's channel for case${e.markersMissing.length > 1 ? "s" : ""} ${e.markersMissing.join(", ")}: there is no ground truth for ${e.markersMissing.length > 1 ? "them" : "it"}.`);
    }
  }
  if (!e.syncFound) {
    problems.unshift("The recorded microphone is silent: its opening sync burst never arrived. Was the browser started with the recording as its microphone?");
    return { ok: false, problems, micDriftMs: null, clock: e.clock };
  }
  if (e.endExpected !== null) {
    if (!e.end) {
      problems.push("The recording's closing sync burst never arrived: the microphone lost sound, or ran so far out of step with the audio clock that the run ended first.");
    } else if (micDriftMs !== null && Math.abs(micDriftMs) > MIC_DRIFT_LIMIT_MS) {
      problems.push(
        `The recorded microphone and the audio clock drifted ${ms(Math.abs(micDriftMs))} apart over the run (the recording ran ${micDriftMs < 0 ? "ahead of" : "behind"} the audio clock; limit ${MIC_DRIFT_LIMIT_MS} ms). Every answer after the first is placed by that clock, so the expected times are wrong by up to that much.`,
      );
    }
  }
  if (e.clock && e.clock.lostMs > AUDIO_LOST_LIMIT_MS) {
    problems.push(
      `The audio clock counted ${(e.clock.audioPerWall * 100).toFixed(1)}% of real time: it fell ${ms(e.clock.lostMs)} behind in ${Math.round(e.clock.spanSec)} s (longest stall ${ms(e.clock.worstStallMs)}). The audio thread isn't getting the processor: a CPU quota, or a machine too busy to keep real time.`,
    );
  }
  return { ok: problems.length === 0, problems, micDriftMs, clock: e.clock };
}

export interface ReplayDifference {
  id: number;
  liveMs: number | null;
  replayMs: number | null;
}

/**
 * The detectors are pure: a replay of a run's own recording must measure what
 * the browser measured. Where it doesn't, that result hung on something other
 * than the audio (the order things arrived in, a rounding), and tuning against
 * recordings can't be trusted for it.
 */
export function replayDifferences(cases: { id: number; trueOnset: number; detectedResponse: number | null }[], trace: Trace): ReplayDifference[] {
  const again = replay(trace).measurements;
  const ms = (x: number | null) => (x === null ? null : Math.round(x * 1000));
  const out: ReplayDifference[] = [];
  for (const c of cases) {
    const m = again.find((x) => x.kind === "response" && Math.abs(x.onset - c.trueOnset) < 0.6);
    const replayed = m && m.kind === "response" ? m.seconds : null;
    const same = c.detectedResponse === null ? replayed === null : replayed !== null && Math.abs(c.detectedResponse - replayed) < 0.005;
    if (!same) out.push({ id: c.id, liveMs: ms(c.detectedResponse), replayMs: ms(replayed) });
  }
  return out;
}
