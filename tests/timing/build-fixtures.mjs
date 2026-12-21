#!/usr/bin/env node
// Builds the recorded-audio fixtures for the response-timing harness.
//
//   NODE_USE_ENV_PROXY=1 node tests/timing/build-fixtures.mjs [--envelopes]
//
// 1. Synthesizes any missing clip (question, answer, babble talker) with OpenAI TTS into
//    fixtures/clips/ as 24 kHz mono PCM16 WAV. Existing clips are reused (no API call) as long
//    as their request (model, voice, text, instructions) in clips.json still matches cases.json.
// 2. Labels every clip from its clean audio (short-time RMS, see detectLabels).
// 3. Lays the answers out on one timeline and writes fixtures/build/mic.wav (48 kHz mono PCM16)
//    plus fixtures/manifest.json.
// Same clips in -> byte-identical outputs (noise comes from a seeded PRNG). No npm dependencies.
//
// --envelopes prints an ASCII RMS envelope around every label, for eyeballing.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.join(HERE, 'fixtures');
const CLIPS_DIR = path.join(FIXTURES, 'clips');
const BUILD_DIR = path.join(FIXTURES, 'build');

export const CLIP_RATE = 24000;
export const MIC_RATE = 48000;

// Label parameters.
export const LABEL = {
  windowMs: 2,
  hopMs: 1,
  floorDb: -55, // threshold never goes below this (dBFS)
  relDb: 35, // threshold = P95(frame dB) - relDb
  percentile: 0.95,
  minRunMs: 20, // onset must be followed by >= 20 ms of mostly-active windows
  mostly: 0.75, // "mostly" = at least 75 % of those windows above threshold
  tailGapMs: 50, // activity separated from the speech by >= 50 ms is a separate cluster
};

// Clip trimming at synthesis time: keep this much lead-in/tail around activity above -60 dBFS.
const TRIM = { detectDb: -60, leadMs: 300, tailMs: 400, fadeMs: 5 };

// Mic layout.
const LAYOUT = {
  syncBurstTime: 1.0,
  burst: { freq: 1000, ms: 60, amp: 0.5, fadeOutMs: 3 },
  // 30 s of quiet before case 1 lets a WebRTC path settle (its jitter buffer adapts early in a call).
  firstOnsetAfterBurstMs: 30000,
  turnPadMs: 2500, // spacing = questionSpan + gap + turnPad ...
  minSpacingMs: 4500, // ... but never less than this, so noise beds of adjacent cases never touch
  // Background noise is continuous in real rooms: the bed starts 500 ms after the previous
  // answer ends (4-7 s before this answer), not out of digital silence just before it.
  noiseLeadAfterPrevAnswerMs: 500,
  noiseTailMs: 1000,
  noiseFadeMs: 200,
  // A second burst after the last answer. The harness places every answer on the audio clock from
  // the first burst alone; where this one lands says whether the recording and the audio clock stayed
  // in step for the whole run. If they didn't, the ground truth is off and the run proves nothing.
  endBurstAfterMs: 2000,
  endSilenceMs: 4000,
  noiseSeed: 0x0d0c0de,
};

// ---------------------------------------------------------------------------------------------
// WAV I/O (PCM16; reader also accepts multi-channel, mixed down)

export function encodeWav(int16, sampleRate) {
  const dataBytes = int16.length * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < int16.length; i++) buf.writeInt16LE(int16[i], 44 + i * 2);
  return buf;
}

export function readWav(file) {
  const buf = fs.readFileSync(file);
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error(`${file}: not a RIFF/WAVE file`);
  }
  let pos = 12;
  let fmt = null;
  while (pos + 8 <= buf.length) {
    const id = buf.toString('ascii', pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    const body = pos + 8;
    if (id === 'fmt ') {
      fmt = {
        format: buf.readUInt16LE(body),
        channels: buf.readUInt16LE(body + 2),
        sampleRate: buf.readUInt32LE(body + 4),
        bits: buf.readUInt16LE(body + 14),
      };
    } else if (id === 'data') {
      if (!fmt || fmt.format !== 1 || fmt.bits !== 16) throw new Error(`${file}: only PCM16 is supported`);
      const frames = Math.floor(Math.min(size, buf.length - body) / (2 * fmt.channels));
      const samples = new Float64Array(frames);
      for (let i = 0; i < frames; i++) {
        let acc = 0;
        for (let c = 0; c < fmt.channels; c++) acc += buf.readInt16LE(body + (i * fmt.channels + c) * 2);
        samples[i] = acc / fmt.channels / 32768;
      }
      return { sampleRate: fmt.sampleRate, samples };
    }
    pos = body + size + (size & 1);
  }
  throw new Error(`${file}: no data chunk`);
}

function floatToInt16(x) {
  const out = new Int16Array(x.length);
  for (let i = 0; i < x.length; i++) {
    const v = Math.round(x[i] * 32768);
    out[i] = v > 32767 ? 32767 : v < -32768 ? -32768 : v;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Labelling

export function frameDb(x, sampleRate, { windowMs = LABEL.windowMs, hopMs = LABEL.hopMs } = {}) {
  const win = Math.round((windowMs / 1000) * sampleRate);
  const hop = Math.round((hopMs / 1000) * sampleRate);
  const n = x.length < win ? 0 : Math.floor((x.length - win) / hop) + 1;
  const db = new Float64Array(n);
  for (let f = 0; f < n; f++) {
    let e = 0;
    const s = f * hop;
    for (let i = s; i < s + win; i++) e += x[i] * x[i];
    const ms = e / win;
    db[f] = ms > 1e-12 ? 10 * Math.log10(ms) : -120;
  }
  return { db, win, hop };
}

// Returns times in seconds within the clip. thresholdDb can be forced via opts.thresholdDb.
export function detectLabels(x, sampleRate, opts = {}) {
  const P = { ...LABEL, ...opts };
  const { db, win, hop } = frameDb(x, sampleRate, P);
  const n = db.length;
  const sorted = Float64Array.from(db).sort();
  const p95Db = sorted[Math.max(0, Math.ceil(P.percentile * n) - 1)];
  const thresholdDb = opts.thresholdDb ?? Math.max(P.floorDb, p95Db - P.relDb);
  const above = new Uint8Array(n);
  for (let f = 0; f < n; f++) above[f] = db[f] > thresholdDb ? 1 : 0;

  const minRun = Math.round(P.minRunMs / P.hopMs);
  const need = Math.ceil(P.mostly * minRun);
  let firstActive = -1;
  let onsetFrame = -1;
  for (let f = 0; f + minRun <= n; f++) {
    if (!above[f]) continue;
    if (firstActive < 0) firstActive = f;
    let c = 0;
    for (let k = f; k < f + minRun; k++) c += above[k];
    if (c >= need) {
      onsetFrame = f;
      break;
    }
  }

  // Walk back from the last active window. A cluster = active windows connected by gaps shorter
  // than tailGapMs. A tail cluster with < minRunMs of activity is isolated noise (click, breath
  // pop) and is skipped.
  const tailGap = Math.round(P.tailGapMs / P.hopMs);
  let lastActive = -1;
  for (let f = n - 1; f >= 0; f--) if (above[f]) { lastActive = f; break; }
  let endFrame = -1;
  let j = lastActive;
  while (j >= 0) {
    let active = 0;
    let gap = 0;
    let start = j;
    for (let k = j; k >= 0; k--) {
      if (above[k]) { active++; gap = 0; start = k; }
      else if (++gap >= tailGap) break;
    }
    if (active >= minRun) { endFrame = j; break; }
    j = start - 1;
    while (j >= 0 && !above[j]) j--;
  }
  if (onsetFrame < 0 || endFrame < 0) throw new Error('no speech found');

  // Active-speech RMS: samples covered by an above-threshold window between onset and end.
  const covered = new Uint8Array(x.length);
  for (let f = onsetFrame; f <= endFrame; f++) if (above[f]) covered.fill(1, f * hop, f * hop + win);
  let e = 0;
  let cnt = 0;
  for (let i = 0; i < x.length; i++) if (covered[i]) { e += x[i] * x[i]; cnt++; }

  return {
    thresholdDb,
    p95Db,
    onset: (onsetFrame * hop) / sampleRate,
    speechEnd: (endFrame * hop + win) / sampleRate,
    onsetSample: onsetFrame * hop,
    speechEndSample: endFrame * hop + win,
    firstActive: firstActive < 0 ? null : (firstActive * hop) / sampleRate,
    lastActiveEnd: lastActive < 0 ? null : (lastActive * hop + win) / sampleRate,
    activeRms: Math.sqrt(e / Math.max(1, cnt)),
    db,
    hop,
    win,
  };
}

export function envelopeAscii(lab, sampleRate, centerSec, { beforeMs = 60, afterMs = 60, stepMs = 3, mark = '' } = {}) {
  const { db, hop, win, thresholdDb } = lab;
  const lines = [];
  const centerF = Math.round((centerSec * sampleRate) / hop);
  const stepF = Math.max(1, Math.round((stepMs / 1000) * sampleRate / hop));
  const fromF = Math.max(0, centerF - Math.round((beforeMs / 1000) * sampleRate / hop));
  const toF = Math.min(db.length - 1, centerF + Math.round((afterMs / 1000) * sampleRate / hop));
  const col = (v) => Math.max(0, Math.min(60, Math.round((v + 80) * 0.75)));
  const thrCol = col(thresholdDb);
  for (let f = fromF; f <= toF; f += stepF) {
    let m = -120;
    for (let k = f; k < Math.min(db.length, f + stepF); k++) m = Math.max(m, db[k]);
    const c = col(m);
    let bar = '';
    for (let i = 0; i <= 60; i++) bar += i === thrCol ? '|' : i < c ? '#' : ' ';
    const t = (f * hop) / sampleRate;
    const tag = f <= centerF && centerF < f + stepF ? ` <- ${mark}` : '';
    lines.push(`${t.toFixed(3)}s ${m.toFixed(1).padStart(6)} dB ${bar}${tag}`);
  }
  return `  threshold ${thresholdDb.toFixed(1)} dBFS (|), window ${(win / sampleRate) * 1000} ms\n  ` + lines.join('\n  ');
}

// ---------------------------------------------------------------------------------------------
// DSP helpers

function besselI0(x) {
  let sum = 1;
  let term = 1;
  const q = (x * x) / 4;
  for (let k = 1; k < 200; k++) {
    term *= q / (k * k);
    sum += term;
    if (term < sum * 1e-17) break;
  }
  return sum;
}

const gcd = (a, b) => (b ? gcd(b, a % b) : a);

// Rational-ratio polyphase resampler with a Kaiser-windowed sinc kernel. Zero-phase (the kernel
// is centred), so timing is preserved exactly; output sample n sits at input time n * in/out.
export function resample(x, inRate, outRate, { halfTaps = 64, beta = 10, cutoff = 0.95 } = {}) {
  if (inRate === outRate) return Float64Array.from(x);
  const g = gcd(inRate, outRate);
  const L = outRate / g;
  const M = inRate / g;
  const scale = Math.min(1, L / M);
  const fc = cutoff * scale; // cutoff relative to the input Nyquist
  const half = Math.ceil(halfTaps / scale); // kernel half-width in input samples
  const i0b = besselI0(beta);
  const phases = [];
  for (let p = 0; p < L; p++) {
    const frac = p / L;
    const taps = new Float64Array(2 * half);
    let sum = 0;
    for (let j = 0; j < 2 * half; j++) {
      const tau = frac - (j - half + 1);
      const r = tau / half;
      const w = Math.abs(r) >= 1 ? 0 : besselI0(beta * Math.sqrt(1 - r * r)) / i0b;
      const s = tau === 0 ? 1 : Math.sin(Math.PI * fc * tau) / (Math.PI * fc * tau);
      taps[j] = fc * s * w;
      sum += taps[j];
    }
    for (let j = 0; j < taps.length; j++) taps[j] /= sum; // unity DC gain per phase
    phases.push(taps);
  }
  const outLen = Math.ceil((x.length * L) / M);
  const y = new Float64Array(outLen);
  for (let n = 0; n < outLen; n++) {
    const num = n * M;
    const k0 = Math.floor(num / L);
    const taps = phases[num - k0 * L];
    let acc = 0;
    const base = k0 - half + 1;
    const jFrom = Math.max(0, -base);
    const jTo = Math.min(taps.length, x.length - base);
    for (let j = jFrom; j < jTo; j++) acc += x[base + j] * taps[j];
    y[n] = acc;
  }
  return y;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function removeMean(x) {
  let m = 0;
  for (let i = 0; i < x.length; i++) m += x[i];
  m /= x.length || 1;
  for (let i = 0; i < x.length; i++) x[i] -= m;
  return x;
}

function rms(x) {
  let e = 0;
  for (let i = 0; i < x.length; i++) e += x[i] * x[i];
  return Math.sqrt(e / (x.length || 1));
}

// Pink noise: white noise from a seeded PRNG through Paul Kellet's refined pinking filter.
function pinkNoise(n, seed) {
  const rnd = mulberry32(seed);
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  const out = new Float64Array(n);
  for (let i = -20000; i < n; i++) {
    const w = rnd() * 2 - 1;
    b0 = 0.99886 * b0 + w * 0.0555179;
    b1 = 0.99332 * b1 + w * 0.0750759;
    b2 = 0.969 * b2 + w * 0.153852;
    b3 = 0.8665 * b3 + w * 0.3104856;
    b4 = 0.55 * b4 + w * 0.5329522;
    b5 = -0.7616 * b5 - w * 0.016898;
    const v = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362;
    b6 = w * 0.115926;
    if (i >= 0) out[i] = v;
  }
  return removeMean(out);
}

// Babble: every talker loops (sentence + 200 ms pause) from a seeded random offset; summed.
function babbleNoise(n, talkers, seed) {
  const rnd = mulberry32(seed);
  const out = new Float64Array(n);
  for (const t of talkers) {
    let pos = Math.floor(rnd() * t.length);
    for (let i = 0; i < n; i++) {
      out[i] += t[pos];
      if (++pos >= t.length) pos = 0;
    }
  }
  return removeMean(out);
}

function applyFades(x, fadeSamples) {
  const f = Math.min(fadeSamples, Math.floor(x.length / 2));
  for (let i = 0; i < f; i++) {
    const g = 0.5 - 0.5 * Math.cos((Math.PI * (i + 0.5)) / f);
    x[i] *= g;
    x[x.length - 1 - i] *= g;
  }
  return x;
}

// ---------------------------------------------------------------------------------------------
// TTS with cache

let apiCalls = 0;

async function tts({ model, voice, input, instructions }) {
  for (let attempt = 1; ; attempt++) {
    apiCalls++;
    let res;
    try {
      res = await fetch('https://api.openai.com/v1/audio/speech', {
        method: 'POST',
        headers: { Authorization: 'Bearer sk-dummy', 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, voice, input, instructions, response_format: 'pcm' }),
      });
    } catch (e) {
      if (attempt < 3) continue;
      throw new Error(`TTS request failed (${e.cause?.code ?? e.message}). Behind a proxy? Run with NODE_USE_ENV_PROXY=1.`);
    }
    if (res.ok) {
      const b = Buffer.from(await res.arrayBuffer());
      return b.subarray(0, b.length - (b.length % 2));
    }
    const body = await res.text();
    if ((res.status === 429 || res.status >= 500) && attempt < 3) {
      await new Promise((r) => setTimeout(r, 2000 * attempt));
      continue;
    }
    const err = new Error(`TTS ${res.status}: ${body.slice(0, 300)}`);
    err.status = res.status;
    err.body = body;
    throw err;
  }
}

function pcmToFloat(buf) {
  const x = new Float64Array(buf.length / 2);
  for (let i = 0; i < x.length; i++) x[i] = buf.readInt16LE(i * 2) / 32768;
  return x;
}

// Cut long TTS lead-in / tail silence (keeps TRIM.leadMs / tailMs around activity > -60 dBFS).
function trimClip(pcm) {
  const x = pcmToFloat(pcm);
  const lab = detectLabels(x, CLIP_RATE, { thresholdDb: TRIM.detectDb });
  const start = Math.max(0, lab.onsetSample - Math.round((TRIM.leadMs / 1000) * CLIP_RATE));
  const end = Math.min(x.length, lab.speechEndSample + Math.round((TRIM.tailMs / 1000) * CLIP_RATE));
  const y = x.slice(start, end);
  const fade = Math.round((TRIM.fadeMs / 1000) * CLIP_RATE);
  for (let i = 0; i < fade; i++) {
    const g = (i + 0.5) / fade;
    if (start > 0) y[i] *= g;
    if (end < x.length) y[y.length - 1 - i] *= g;
  }
  return { int16: floatToInt16(y), cutLeadMs: (start / CLIP_RATE) * 1000, cutTailMs: ((x.length - end) / CLIP_RATE) * 1000 };
}

// TTS output often starts mid-phoneme (no lead-in), which turns a soft onset into a hard step.
// For clips with a `leadIn` phrase, the request is "<leadIn> <text>" and the lead-in is cut away
// inside the first pause (>= 150 ms below the label threshold) after it, keeping up to 250 ms of
// that pause in front of the text so its onset rises naturally out of silence.
function cutLeadIn(pcm) {
  const x = pcmToFloat(pcm);
  const lab = detectLabels(x, CLIP_RATE);
  const { db, hop, thresholdDb } = lab;
  const onsetF = lab.onsetSample / hop;
  const endF = (lab.speechEndSample - lab.win) / hop;
  let runStart = -1;
  for (let f = onsetF + 150; f <= endF; f++) {
    if (db[f] <= thresholdDb) {
      if (runStart < 0) runStart = f;
    } else {
      if (runStart >= 0 && f - runStart >= 150) {
        const keep = Math.min(250, Math.floor((f - runStart) / 2));
        const cut = (f - keep) * hop;
        const y = x.slice(cut);
        const fade = Math.round(0.01 * CLIP_RATE);
        for (let i = 0; i < fade; i++) y[i] *= (i + 0.5) / fade;
        const out = Buffer.alloc(y.length * 2);
        floatToInt16(y).forEach((v, i) => out.writeInt16LE(v, i * 2));
        return { pcm: out, cutMs: (cut / CLIP_RATE) * 1000 };
      }
      runStart = -1;
    }
  }
  return null;
}

// Lead-in cut (optional) + trim + plausibility check (TTS sometimes "performs" the line, e.g.
// answers a question, or returns near-silence: speech should take 0.02-0.15 s per character).
function processTts(pcm, job) {
  let leadCutMs = null;
  if (job.leadIn) {
    const c = cutLeadIn(pcm);
    if (!c) return { why: 'no pause found after the lead-in phrase' };
    pcm = c.pcm;
    leadCutMs = c.cutMs;
  }
  let t;
  let secPerChar = Infinity;
  try {
    t = trimClip(pcm);
    const lab = detectLabels(Float64Array.from(t.int16, (v) => v / 32768), CLIP_RATE);
    secPerChar = (lab.speechEnd - lab.onset) / job.text.length;
  } catch {
    return { why: 'no speech found' };
  }
  if (!(secPerChar >= 0.02 && secPerChar <= 0.15)) return { why: `implausible duration (${secPerChar.toFixed(3)} s/char)` };
  return { t, leadCutMs };
}

async function ensureClips(jobs, meta) {
  const todo = [];
  for (const job of jobs) {
    const file = path.join(CLIPS_DIR, job.file);
    const m = meta[job.file];
    const exists = fs.existsSync(file);
    const same = m && m.model === job.model && m.requestedVoice === job.voice && m.text === job.text && m.instructions === job.instructions && (m.leadIn ?? null) === (job.leadIn ?? null);
    if (exists && (same || !m)) {
      if (!m) {
        console.warn(`! ${job.file} exists without clips.json entry; assuming it matches the request`);
        meta[job.file] = { model: job.model, requestedVoice: job.voice, voice: job.voice, text: job.text, instructions: job.instructions };
      }
      continue;
    }
    todo.push(job);
  }
  if (!todo.length) return;
  console.log(`Synthesizing ${todo.length} clip(s) with ${todo[0].model} ...`);
  let next = 0;
  async function worker() {
    while (next < todo.length) {
      const job = todo[next++];
      const input = job.leadIn ? `${job.leadIn} ${job.text}` : job.text;
      let pcm = null;
      let used = null;
      for (const voice of [job.voice, ...job.fallbackVoices]) {
        try {
          pcm = await tts({ model: job.model, voice, input, instructions: job.instructions });
          used = voice;
          break;
        } catch (e) {
          if (e.status === 400 && /voice/i.test(e.body ?? '')) {
            console.warn(`! voice "${voice}" rejected for ${job.file}: ${e.body.slice(0, 160)}`);
            continue;
          }
          throw e;
        }
      }
      if (!pcm) throw new Error(`${job.file}: every voice was rejected`);
      let r = processTts(pcm, job);
      if (!r.t) {
        console.warn(`! ${job.file}: ${r.why}; retrying once`);
        r = processTts(await tts({ model: job.model, voice: used, input, instructions: job.instructions }), job);
        if (!r.t) throw new Error(`${job.file}: ${r.why} (twice); adjust its text/instructions in cases.json`);
      }
      const { t } = r;
      fs.writeFileSync(path.join(CLIPS_DIR, job.file), encodeWav(t.int16, CLIP_RATE));
      meta[job.file] = {
        model: job.model,
        requestedVoice: job.voice,
        voice: used,
        text: job.text,
        ...(job.leadIn ? { leadIn: job.leadIn, leadInCutMs: Math.round(r.leadCutMs) } : {}),
        instructions: job.instructions,
        trimmedLeadMs: Math.round(t.cutLeadMs),
        trimmedTailMs: Math.round(t.cutTailMs),
      };
      console.log(`  ${job.file}  voice=${used}  ${(t.int16.length / CLIP_RATE).toFixed(2)} s`);
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()]);
}

// ---------------------------------------------------------------------------------------------

const r6 = (v) => Math.round(v * 1e6) / 1e6;
const pad2 = (n) => String(n).padStart(2, '0');

function writeIfChanged(file, data) {
  if (fs.existsSync(file) && Buffer.compare(fs.readFileSync(file), Buffer.from(data)) === 0) return;
  fs.writeFileSync(file, data);
}

async function main() {
  const showEnvelopes = process.argv.includes('--envelopes');
  const spec = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'cases.json'), 'utf8'));
  const D = spec.defaults;
  fs.mkdirSync(CLIPS_DIR, { recursive: true });
  fs.mkdirSync(BUILD_DIR, { recursive: true });

  // ---- 1. clips
  const metaFile = path.join(CLIPS_DIR, 'clips.json');
  const meta = fs.existsSync(metaFile) ? JSON.parse(fs.readFileSync(metaFile, 'utf8')) : {};
  const jobs = [];
  for (const c of spec.cases) {
    const q = { ...D.question, ...c.question };
    const a = { ...D.answer, ...c.answer };
    jobs.push({ file: `q${pad2(c.id)}.wav`, model: D.model, voice: q.voice, fallbackVoices: q.fallbackVoices, text: q.text, instructions: q.instructions });
    jobs.push({ file: `a${pad2(c.id)}.wav`, model: D.model, voice: a.voice, fallbackVoices: a.fallbackVoices, text: a.text, instructions: a.instructions, leadIn: a.leadIn });
  }
  const babbleNeeded = spec.cases.some((c) => c.noise?.type === 'babble');
  if (babbleNeeded) {
    for (const b of spec.babble) {
      const bb = { ...D.babble, ...b };
      jobs.push({ file: `babble${b.id}.wav`, model: D.model, voice: bb.voice, fallbackVoices: bb.fallbackVoices, text: bb.text, instructions: bb.instructions });
    }
  }
  try {
    await ensureClips(jobs, meta);
  } finally {
    const sortedMeta = Object.fromEntries(Object.keys(meta).sort().map((k) => [k, meta[k]]));
    writeIfChanged(metaFile, JSON.stringify(sortedMeta, null, 2) + '\n');
  }

  // ---- 2. labels
  const load = (file) => {
    const w = readWav(path.join(CLIPS_DIR, file));
    if (w.sampleRate !== CLIP_RATE) throw new Error(`${file}: expected ${CLIP_RATE} Hz, got ${w.sampleRate}`);
    return w.samples;
  };
  const anomalies = [];
  const cases = spec.cases.map((c) => {
    const qFile = `q${pad2(c.id)}.wav`;
    const aFile = `a${pad2(c.id)}.wav`;
    const q = load(qFile);
    const a = load(aFile);
    const ql = detectLabels(q, CLIP_RATE);
    const al = detectLabels(a, CLIP_RATE);
    for (const [file, lab] of [[qFile, ql], [aFile, al]]) {
      const lead = (lab.onset - lab.firstActive) * 1000;
      const tail = (lab.lastActiveEnd - lab.speechEnd) * 1000;
      if (lead > 0.5) anomalies.push(`${file}: onset ignores ${lead.toFixed(0)} ms of isolated activity before it (first active window ${lab.firstActive.toFixed(3)} s)`);
      if (tail > 0.5) anomalies.push(`${file}: speechEnd ignores ${tail.toFixed(0)} ms of isolated tail activity (last active window ends ${lab.lastActiveEnd.toFixed(3)} s)`);
    }
    return { c, qFile, aFile, q, a, ql, al };
  });

  if (showEnvelopes) {
    for (const k of cases) {
      console.log(`\n=== case ${k.c.id}: ${k.qFile} "${k.c.question.text}"`);
      console.log(`speechStart ${k.ql.onset.toFixed(3)} s\n${envelopeAscii(k.ql, CLIP_RATE, k.ql.onset, { mark: 'speechStart' })}`);
      console.log(`speechEnd ${k.ql.speechEnd.toFixed(3)} s\n${envelopeAscii(k.ql, CLIP_RATE, k.ql.speechEnd - 0.002, { beforeMs: 90, afterMs: 120, mark: 'speechEnd (window start)' })}`);
      console.log(`=== case ${k.c.id}: ${k.aFile} "${k.c.answer.text}"`);
      console.log(`onset ${k.al.onset.toFixed(3)} s\n${envelopeAscii(k.al, CLIP_RATE, k.al.onset, { beforeMs: 150, afterMs: 90, mark: 'onset' })}`);
    }
  }

  // ---- 3. layout (all placements in whole milliseconds = whole samples at 48 kHz)
  const msOf = (sec) => Math.round(sec * 1000);
  const burstStartMs = msOf(LAYOUT.syncBurstTime);
  let prevEndMs = burstStartMs + LAYOUT.burst.ms;
  for (const [i, k] of cases.entries()) {
    const qSpanMs = msOf(k.ql.speechEnd) - msOf(k.ql.onset);
    const gapMs = msOf(k.c.gap);
    let onsetMs = prevEndMs + Math.max(qSpanMs + gapMs + LAYOUT.turnPadMs, LAYOUT.minSpacingMs);
    if (i === 0) onsetMs = Math.max(onsetMs, burstStartMs + LAYOUT.firstOnsetAfterBurstMs);
    k.onsetMs = onsetMs;
    k.gapMs = gapMs;
    k.answerEndMs = onsetMs + msOf(k.al.speechEnd) - msOf(k.al.onset);
    prevEndMs = k.answerEndMs;
  }

  // Babble talkers: 48 kHz, cut to their speech (+-50 ms, 20 ms fades), equal active RMS, + pause.
  let talkers = null;
  if (babbleNeeded) {
    talkers = spec.babble.map((b) => {
      const x = load(`babble${b.id}.wav`);
      const lab = detectLabels(x, CLIP_RATE);
      const s = Math.max(0, lab.onsetSample - 0.05 * CLIP_RATE);
      const e = Math.min(x.length, lab.speechEndSample + 0.05 * CLIP_RATE);
      const seg = applyFades(x.slice(s, e), 0.02 * CLIP_RATE);
      for (let i = 0; i < seg.length; i++) seg[i] /= lab.activeRms;
      const up = resample(seg, CLIP_RATE, MIC_RATE);
      const t = new Float64Array(up.length + 0.2 * MIC_RATE);
      t.set(up);
      return t;
    });
  }

  // ---- 4. mic
  const S = (ms) => (ms * MIC_RATE) / 1000; // ms -> samples (exact for whole ms)
  const last = cases[cases.length - 1];
  const lastClipEnd = S(last.onsetMs) - msOf(last.al.onset) * (MIC_RATE / 1000) + last.a.length * (MIC_RATE / CLIP_RATE);
  const lastNoiseEnd = last.c.noise?.type && last.c.noise.type !== 'none' ? S(last.answerEndMs + LAYOUT.noiseTailMs) : 0;
  const endBurstMs = Math.ceil(Math.max(lastClipEnd, lastNoiseEnd, S(last.answerEndMs)) / S(1)) + LAYOUT.endBurstAfterMs;
  const totalMs = endBurstMs + LAYOUT.endSilenceMs;
  const total = S(totalMs);
  const speech = new Float64Array(total);
  const noise = new Float64Array(total);
  const mic = new Float64Array(total);

  // sync bursts: sin from phase 0 at exactly syncBurstTime (and again at endBurstTime), no fade-in, linear fade-out
  for (const startMs of [burstStartMs, endBurstMs]) {
    const b = LAYOUT.burst;
    const n = S(b.ms);
    const fade = S(b.fadeOutMs);
    const start = S(startMs);
    for (let i = 0; i < n; i++) {
      const g = i >= n - fade ? (n - i) / fade : 1;
      mic[start + i] = b.amp * g * Math.sin((2 * Math.PI * b.freq * i) / MIC_RATE);
    }
  }

  const checks = [];
  for (const [ki, k] of cases.entries()) {
    const gainDb = k.c.gainDb ?? 0;
    const gain = Math.pow(10, gainDb / 20);
    const up = resample(k.a, CLIP_RATE, MIC_RATE);
    const clipStart = S(k.onsetMs) - S(msOf(k.al.onset));
    for (let i = 0; i < up.length; i++) speech[clipStart + i] += up[i] * gain;
    k.clipStartSample = clipStart;

    // resampling check on the placed, noise-free answer region
    const region = speech.slice(clipStart, clipStart + up.length);
    const ungained = region.map((v) => v / gain);
    const l48 = detectLabels(ungained, MIC_RATE);
    const l48g = detectLabels(region, MIC_RATE);
    checks.push({
      id: k.c.id,
      onsetErrMs: (clipStart / MIC_RATE + l48.onset - k.onsetMs / 1000) * 1000,
      endErrMs: (clipStart / MIC_RATE + l48.speechEnd - k.answerEndMs / 1000) * 1000,
      gainedOnsetErrMs: (clipStart / MIC_RATE + l48g.onset - k.onsetMs / 1000) * 1000,
    });

    const nz = k.c.noise ?? { type: 'none' };
    if (nz.type && nz.type !== 'none') {
      const prevEndMs = ki > 0 ? cases[ki - 1].answerEndMs : burstStartMs + LAYOUT.burst.ms;
      const startMs = prevEndMs + LAYOUT.noiseLeadAfterPrevAnswerMs;
      const endMs = k.answerEndMs + LAYOUT.noiseTailMs;
      const n = S(endMs - startMs);
      const seed = (LAYOUT.noiseSeed + k.c.id * 7919) >>> 0;
      let seg;
      if (nz.type === 'pink') seg = pinkNoise(n, seed);
      else if (nz.type === 'babble') seg = babbleNoise(n, talkers, seed);
      else throw new Error(`case ${k.c.id}: unknown noise type ${nz.type}`);
      const target = (k.al.activeRms * gain) / Math.pow(10, nz.snrDb / 20);
      const g = target / rms(seg);
      for (let i = 0; i < n; i++) seg[i] *= g;
      applyFades(seg, S(LAYOUT.noiseFadeMs));
      const s0 = S(startMs);
      for (let i = 0; i < n; i++) noise[s0 + i] += seg[i];
      k.noiseStartMs = startMs;
      k.noiseEndMs = endMs;
      k.noiseSeed = seed;
    }
  }
  let peak = 0;
  let clipped = 0;
  for (let i = 0; i < total; i++) {
    mic[i] += speech[i] + noise[i];
    const a = Math.abs(mic[i]);
    if (a > peak) peak = a;
    if (a >= 32767 / 32768) clipped++;
  }
  const micFile = path.join(BUILD_DIR, 'mic.wav');
  const micBuf = encodeWav(floatToInt16(mic), MIC_RATE);
  fs.writeFileSync(micFile, micBuf);

  // ---- 5. manifest
  const manifest = {
    sampleRate: MIC_RATE,
    syncBurstTime: LAYOUT.syncBurstTime,
    endBurstTime: endBurstMs / 1000,
    syncBurst: { freqHz: LAYOUT.burst.freq, durationSec: LAYOUT.burst.ms / 1000, amplitude: LAYOUT.burst.amp, fadeOutSec: LAYOUT.burst.fadeOutMs / 1000, phase: 'sine from 0 at syncBurstTime, no fade-in' },
    micFile: 'build/mic.wav',
    durationSec: totalMs / 1000,
    durationSamples: total,
    labeling: { ...LABEL, clipSampleRate: CLIP_RATE },
    layout: { firstOnsetAfterBurstSec: LAYOUT.firstOnsetAfterBurstMs / 1000, rule: 'answerOnsetTime_k = prevAnswerSpeechEndTime + max(questionSpan_k + gap_k + 2.5, 4.5); prev for case 1 = sync burst end', noiseLead: 'starts noiseLeadAfterPrevAnswerSec after the previous answer ends', noiseLeadAfterPrevAnswerSec: LAYOUT.noiseLeadAfterPrevAnswerMs / 1000, noiseTailSec: LAYOUT.noiseTailMs / 1000, noiseFadeSec: LAYOUT.noiseFadeMs / 1000, snrReference: 'active-speech RMS of the answer after gain' },
    cases: cases.map((k) => {
      const qm = meta[k.qFile];
      const am = meta[k.aFile];
      const nz = k.c.noise ?? { type: 'none', snrDb: null };
      return {
        id: k.c.id,
        question: {
          file: `clips/${k.qFile}`,
          voice: qm.voice,
          text: k.c.question.text,
          ending: k.c.question.ending,
          duration: r6(k.q.length / CLIP_RATE),
          speechStart: r6(k.ql.onset),
          speechEnd: r6(k.ql.speechEnd),
          thresholdDb: Math.round(k.ql.thresholdDb * 10) / 10,
        },
        answer: {
          file: `clips/${k.aFile}`,
          voice: am.voice,
          text: k.c.answer.text,
          onsetType: k.c.answer.onsetType,
          duration: r6(k.a.length / CLIP_RATE),
          onset: r6(k.al.onset),
          speechEnd: r6(k.al.speechEnd),
          gainDb: k.c.gainDb ?? 0,
          thresholdDb: Math.round(k.al.thresholdDb * 10) / 10,
        },
        gap: k.gapMs / 1000,
        noise: nz.type === 'none' || !nz.type
          ? { type: 'none', snrDb: null }
          : { type: nz.type, snrDb: nz.snrDb, startTime: k.noiseStartMs / 1000, endTime: k.noiseEndMs / 1000, seed: k.noiseSeed },
        answerOnsetTime: k.onsetMs / 1000,
        answerOnsetSample: S(k.onsetMs),
        questionEndTime: (k.onsetMs - k.gapMs) / 1000,
        questionEndSample: S(k.onsetMs - k.gapMs),
        questionClipStartTime: (k.onsetMs - k.gapMs - msOf(k.ql.speechEnd)) / 1000,
        answerClipStartTime: r6(k.clipStartSample / MIC_RATE),
        answerSpeechEndTime: k.answerEndMs / 1000,
      };
    }),
  };
  writeIfChanged(path.join(FIXTURES, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

  // ---- 6. report
  console.log('\nResampling check (onset detector re-run on the placed 48 kHz answer, no noise):');
  let worst = 0;
  for (const ch of checks) {
    worst = Math.max(worst, Math.abs(ch.onsetErrMs));
    console.log(`  case ${pad2(ch.id)}  onset ${ch.onsetErrMs >= 0 ? '+' : ''}${ch.onsetErrMs.toFixed(2)} ms  speechEnd ${ch.endErrMs >= 0 ? '+' : ''}${ch.endErrMs.toFixed(2)} ms` +
      (Math.abs(ch.gainedOnsetErrMs - ch.onsetErrMs) > 0.01 ? `  (with gain applied: onset ${ch.gainedOnsetErrMs >= 0 ? '+' : ''}${ch.gainedOnsetErrMs.toFixed(2)} ms)` : '') +
      (Math.abs(ch.onsetErrMs) <= 2 ? '  OK' : '  FAIL'));
  }
  console.log(`  worst onset error ${worst.toFixed(2)} ms -> ${worst <= 2 ? 'PASS' : 'FAIL'} (limit 2 ms)`);

  console.log('\n id | Q voice | Q dur | Q start | Q end  | A voice | A dur | A onset | A end  |  gap | noise      | gain | answerOnsetTime | questionEndTime');
  for (const m of manifest.cases) {
    const nz = m.noise.type === 'none' ? 'clean' : `${m.noise.type} ${m.noise.snrDb}dB`;
    console.log(
      ` ${pad2(m.id)} | ${m.question.voice.padEnd(7)} | ${m.question.duration.toFixed(2)} | ${m.question.speechStart.toFixed(3).padStart(7)} | ${m.question.speechEnd.toFixed(3)} | ` +
      `${m.answer.voice.padEnd(7)} | ${m.answer.duration.toFixed(2)} | ${m.answer.onset.toFixed(3).padStart(7)} | ${m.answer.speechEnd.toFixed(3)} | ${m.gap.toFixed(2)} | ` +
      `${nz.padEnd(10)} | ${String(m.answer.gainDb).padStart(4)} | ${m.answerOnsetTime.toFixed(3).padStart(15)} | ${m.questionEndTime.toFixed(3).padStart(15)}`,
    );
  }
  if (anomalies.length) {
    console.log('\nLabel notes (activity the onset/end rules skipped):');
    for (const a of anomalies) console.log('  ' + a);
  }
  const sha = crypto.createHash('sha256').update(micBuf).digest('hex');
  console.log(`\nmic.wav: ${(total / MIC_RATE).toFixed(3)} s, ${(micBuf.length / 1e6).toFixed(2)} MB, peak ${(20 * Math.log10(peak)).toFixed(2)} dBFS, clipped samples ${clipped}`);
  console.log(`mic.wav sha256 ${sha}`);
  console.log(`API calls this run: ${apiCalls}`);
  if (worst > 2) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
