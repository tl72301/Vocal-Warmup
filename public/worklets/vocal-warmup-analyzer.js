/* Vocal Warmup audio analyzer — AudioWorklet processor.
 *
 * Input 0: microphone. Input 1: the AI voice as it plays on this device.
 * Both are read on the same audio sample clock, so every timestamp below is
 * exact to the sample (seconds of AudioContext time = currentFrame / sampleRate).
 *
 * Posts:
 *   { type: "energy", frames: [{ t, mic, micHi, ai, micPk, aiPk, micHit, aiHit }] }  every 10 ms frame (batched)
 *     micHi: mic RMS above ~2.5 kHz. Fricative onsets (s, f, sh, h) live there,
 *     while most room noise (HVAC, traffic) does not.
 *   { type: "vad", t, samples: Float32Array(512) }  16 kHz mic frames for Silero (t = time of first sample)
 *
 * micHit / aiHit: time of the first sample in the frame whose magnitude crosses
 * HIT_LEVEL, or -1. Used only by the timing harness to find sync bursts.
 */

const ENERGY_MS = 10;
const VAD_RATE = 16000;
const VAD_FRAME = 512;
const HIT_LEVEL = 0.2;
const BATCH = 4;

/** RBJ cookbook biquad: low-pass, or high-pass when `high` is set. */
class Biquad {
  constructor(fc, fs, q, high = false) {
    const w0 = (2 * Math.PI * fc) / fs;
    const alpha = Math.sin(w0) / (2 * q);
    const cos = Math.cos(w0);
    const a0 = 1 + alpha;
    this.b0 = (high ? (1 + cos) / 2 : (1 - cos) / 2) / a0;
    this.b1 = (high ? -(1 + cos) : 1 - cos) / a0;
    this.b2 = this.b0;
    this.a1 = (-2 * cos) / a0;
    this.a2 = (1 - alpha) / a0;
    this.x1 = this.x2 = this.y1 = this.y2 = 0;
  }
  step(x) {
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1;
    this.x1 = x;
    this.y2 = this.y1;
    this.y1 = y;
    return y;
  }
}

class VocalWarmupAnalyzer extends AudioWorkletProcessor {
  constructor() {
    super();
    this.frameLen = Math.round((sampleRate * ENERGY_MS) / 1000);
    this.resetFrame();
    this.batch = [];
    // 4th-order high-pass at 2.5 kHz for the fricative band.
    this.hp1 = new Biquad(2500, sampleRate, 0.5412, true);
    this.hp2 = new Biquad(2500, sampleRate, 1.3066, true);

    // Resampler to 16 kHz for the VAD: 4th-order Butterworth low-pass (two
    // biquads, Q = 0.5412 / 1.3066) at 7 kHz, then linear interpolation.
    this.resample = sampleRate !== VAD_RATE;
    this.step = sampleRate / VAD_RATE;
    if (this.resample) {
      this.lp1 = new Biquad(7000, sampleRate, 0.5412);
      this.lp2 = new Biquad(7000, sampleRate, 1.3066);
    }
    this.nextPos = -1;
    this.prev = 0;
    this.vadBuf = new Float32Array(VAD_FRAME);
    this.vadN = 0;
    this.vadStart = 0;
    this.stopped = false;
    this.port.onmessage = (e) => {
      if (e.data && e.data.type === "stop") this.stopped = true;
    };
  }

  resetFrame() {
    this.fIdx = 0;
    this.fStart = 0;
    this.micSq = 0;
    this.micHiSq = 0;
    this.aiSq = 0;
    this.micPk = 0;
    this.aiPk = 0;
    this.micHit = -1;
    this.aiHit = -1;
  }

  process(inputs) {
    if (this.stopped) return false;
    const base = currentFrame;
    const micCh = inputs[0] || [];
    const aiCh = inputs[1] || [];
    const n = (micCh[0] && micCh[0].length) || (aiCh[0] && aiCh[0].length) || 128;
    if (this.nextPos < 0) this.nextPos = base;

    for (let i = 0; i < n; i++) {
      const abs = base + i;
      let m = 0;
      for (let c = 0; c < micCh.length; c++) m += micCh[c][i];
      if (micCh.length > 1) m /= micCh.length;
      let a = 0;
      for (let c = 0; c < aiCh.length; c++) a += aiCh[c][i];
      if (aiCh.length > 1) a /= aiCh.length;

      // 10 ms energy frames for both channels.
      if (this.fIdx === 0) this.fStart = abs;
      this.micSq += m * m;
      const h = this.hp2.step(this.hp1.step(m));
      this.micHiSq += h * h;
      this.aiSq += a * a;
      const am = m < 0 ? -m : m;
      const aa = a < 0 ? -a : a;
      if (am > this.micPk) this.micPk = am;
      if (aa > this.aiPk) this.aiPk = aa;
      if (this.micHit < 0 && am >= HIT_LEVEL) this.micHit = abs;
      if (this.aiHit < 0 && aa >= HIT_LEVEL) this.aiHit = abs;
      if (++this.fIdx === this.frameLen) {
        this.batch.push({
          t: this.fStart / sampleRate,
          mic: Math.sqrt(this.micSq / this.frameLen),
          micHi: Math.sqrt(this.micHiSq / this.frameLen),
          ai: Math.sqrt(this.aiSq / this.frameLen),
          micPk: this.micPk,
          aiPk: this.aiPk,
          micHit: this.micHit >= 0 ? this.micHit / sampleRate : -1,
          aiHit: this.aiHit >= 0 ? this.aiHit / sampleRate : -1,
        });
        this.resetFrame();
      }

      // 16 kHz mic frames for Silero, each stamped with its first sample's time.
      const y = this.resample ? this.lp2.step(this.lp1.step(m)) : m;
      while (this.nextPos <= abs) {
        const frac = this.nextPos - (abs - 1);
        const v = this.prev + (y - this.prev) * frac;
        if (this.vadN === 0) this.vadStart = this.nextPos / sampleRate;
        this.vadBuf[this.vadN++] = v;
        if (this.vadN === VAD_FRAME) {
          this.port.postMessage({ type: "vad", t: this.vadStart, samples: this.vadBuf }, [this.vadBuf.buffer]);
          this.vadBuf = new Float32Array(VAD_FRAME);
          this.vadN = 0;
        }
        this.nextPos += this.step;
      }
      this.prev = y;
    }

    if (this.batch.length >= BATCH) {
      this.port.postMessage({ type: "energy", frames: this.batch });
      this.batch = [];
    // 4th-order high-pass at 2.5 kHz for the fricative band.
    this.hp1 = new Biquad(2500, sampleRate, 0.5412, true);
    this.hp2 = new Biquad(2500, sampleRate, 1.3066, true);
    }
    return true;
  }
}

registerProcessor("vocal-warmup-analyzer", VocalWarmupAnalyzer);
