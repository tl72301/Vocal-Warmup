/**
 * The round chime: a soft, warm bell made from a few sine partials, so there
 * are no audio files to load. Quiet by design: a soft chime between rounds,
 * and nothing else.
 */

let ctx: AudioContext | null = null;

/** Create (or resume) the chime's context inside a user gesture. */
export function unlockChimes(): void {
  try {
    ctx ??= new AudioContext();
    if (ctx.state === "suspended") void ctx.resume();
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

export function chime(kind: Kind, volume = 0.16): void {
  if (!ctx) return;
  const t0 = ctx.currentTime + 0.02;
  NOTES[kind].forEach((f, k) => {
    const at = t0 + k * 0.16;
    const out = ctx!.createGain();
    out.gain.setValueAtTime(0, at);
    out.gain.linearRampToValueAtTime(volume, at + 0.012);
    out.gain.exponentialRampToValueAtTime(0.0008, at + 1.6);
    out.connect(ctx!.destination);
    // Fundamental plus two soft, slightly inharmonic partials: a bell, not a beep.
    for (const [mult, amp] of [
      [1, 1],
      [2.01, 0.28],
      [3.02, 0.08],
    ] as const) {
      const o = ctx!.createOscillator();
      const g = ctx!.createGain();
      o.type = "sine";
      o.frequency.value = f * mult;
      g.gain.value = amp;
      o.connect(g).connect(out);
      o.start(at);
      o.stop(at + 1.7);
    }
  });
}
