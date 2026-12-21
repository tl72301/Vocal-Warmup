import type { ChimeTone } from "@/lib/look";

/**
 * The round chime, made from a few sine partials, so there are no audio files
 * to load. Quiet by design: a soft chime between rounds, and nothing else.
 * Three tones to choose from in Settings, the same notes in each: a warm bell,
 * a short wooden knock, a thin glass ring.
 */

let ctx: AudioContext | null = null;

/** Create (or resume) the chime's context inside a user gesture. */
export function unlockChimes(): void {
  try {
    ctx ??= new AudioContext();
    // Any stopped state: phones report "interrupted" after a call, not "suspended".
    if (ctx.state !== "running" && ctx.state !== "closed") void ctx.resume().catch(() => undefined);
  } catch {
    ctx = null;
  }
}

type Kind = "start" | "round" | "end";

const NOTES: Record<Kind, number[]> = {
  // A rising fourth to begin, a single bell between rounds, a falling fifth to close.
  start: [523.25, 698.46],
  round: [659.25],
  end: [783.99, 523.25],
};

interface Voice {
  /** Partials: [multiple of the note, loudness]. Slightly off whole numbers, so it rings instead of beeping. */
  partials: readonly (readonly [number, number])[];
  /** Seconds to full loudness, and to silence. */
  attack: number;
  decay: number;
  /** Loudness against the bell's, so the three sound equally soft. */
  gain: number;
  /** The same notes, moved by octaves. */
  octave: number;
}

export const TONES: Record<ChimeTone, Voice> = {
  bell: { partials: [[1, 1], [2.01, 0.28], [3.02, 0.08]], attack: 0.012, decay: 1.6, gain: 1, octave: 0 },
  // A bar of wood: the overtones of a struck bar (about 4x and 10x), gone in half a second.
  wood: { partials: [[1, 1], [3.98, 0.22], [9.9, 0.05]], attack: 0.004, decay: 0.5, gain: 1.25, octave: 0 },
  // Glass: an octave up, nearly pure, slow to bloom and long to fade.
  glass: { partials: [[1, 1], [1.003, 0.6], [2.76, 0.07]], attack: 0.05, decay: 2.4, gain: 0.5, octave: 1 },
};

/** How long a ring may wait for its context to wake; after that it is dropped, not played late. */
const WAKE_MS = 1000;

export function chime(kind: Kind, tone: ChimeTone = "bell", volume = 0.16): void {
  const c = ctx;
  if (!c || c.state === "closed") return;
  if (c.state === "running") return ring(c, kind, tone, volume);
  // A call or the lock screen stops this context along with the rest of the audio, and nothing
  // else wakes it. Wake it for this ring. Notes put on a stopped context all sound together
  // whenever it next starts, so a ring that can't sound now isn't kept.
  const asked = performance.now();
  void c
    .resume()
    .then(() => {
      if (c === ctx && c.state === "running" && performance.now() - asked < WAKE_MS) ring(c, kind, tone, volume);
    })
    .catch(() => undefined);
}

function ring(c: AudioContext, kind: Kind, tone: ChimeTone, volume: number): void {
  const v = TONES[tone];
  const t0 = c.currentTime + 0.02;
  NOTES[kind].forEach((note, k) => {
    const f = note * 2 ** v.octave;
    const at = t0 + k * 0.16;
    const out = c.createGain();
    out.gain.setValueAtTime(0, at);
    out.gain.linearRampToValueAtTime(volume * v.gain, at + v.attack);
    out.gain.exponentialRampToValueAtTime(0.0008, at + v.decay);
    out.connect(c.destination);
    for (const [mult, amp] of v.partials) {
      const o = c.createOscillator();
      const g = c.createGain();
      o.type = "sine";
      o.frequency.value = f * mult;
      g.gain.value = amp;
      o.connect(g).connect(out);
      o.start(at);
      o.stop(at + v.decay + 0.1);
    }
  });
}
