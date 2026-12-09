/**
 * Plays the pre-recorded lines in public/audio/prompts through the given
 * outputs (the speakers and the analyzer's AI input, so they are timed like
 * any other voice). Used by the number check; the Speed round has its own copy.
 */
export class ClipPlayer {
  private buffers = new Map<string, Promise<AudioBuffer | null>>();
  private sources = new Set<AudioBufferSourceNode>();
  private stopped = false;

  constructor(
    private readonly ctx: AudioContext,
    private readonly outputs: AudioNode[],
  ) {}

  load(id: string): Promise<AudioBuffer | null> {
    let p = this.buffers.get(id);
    if (!p) {
      p = fetch(`/audio/prompts/${id}.mp3`)
        .then((r) => r.arrayBuffer())
        .then((b) => this.ctx.decodeAudioData(b))
        .catch(() => null);
      this.buffers.set(id, p);
    }
    return p;
  }

  private start(buf: AudioBuffer, at: number): Promise<void> {
    return new Promise((resolve) => {
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      for (const o of this.outputs) src.connect(o);
      src.onended = () => {
        this.sources.delete(src);
        resolve();
      };
      this.sources.add(src);
      src.start(at);
    });
  }

  /** Play one clip and wait until it ends. */
  async play(id: string): Promise<void> {
    const buf = await this.load(id);
    if (!buf || this.stopped) return;
    await this.start(buf, 0);
  }

  /** Play clips at a steady pace, `gapSec` from one start to the next, and wait for the last to end. */
  async playSequence(ids: string[], gapSec: number): Promise<void> {
    const bufs = await Promise.all(ids.map((id) => this.load(id)));
    if (this.stopped) return;
    const t0 = this.ctx.currentTime + 0.08;
    const all = bufs.map((b, i) => (b ? this.start(b, t0 + i * gapSec) : Promise.resolve()));
    await Promise.all(all);
  }

  stop(): void {
    this.stopped = true;
    for (const s of this.sources) {
      try {
        s.stop();
      } catch {
        /* already stopped */
      }
    }
    this.sources.clear();
  }
}
