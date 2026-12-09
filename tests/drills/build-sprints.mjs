#!/usr/bin/env node
// Builds the recorded-audio fixtures for the category-sprint drill.
//
//   NODE_USE_ENV_PROXY=1 node tests/drills/build-sprints.mjs
//
// 1. Reads fixtures/sprints-src.json, derives every item's valid / filler / duplicateOf tags and
//    checks the derived count against the hand-written handCount of each sprint.
// 2. Synthesizes any missing "take" with OpenAI TTS. A take is up to maxLinesPerTake script lines
//    of one sprint, spoken in one request (one line per item or filler). It is split at its
//    pauses into one clip per line and stored in fixtures/clips/sNN/cKK.wav (24 kHz mono PCM16).
//    A take whose pauses do not match its lines (TTS dropped, merged or added a line) is
//    re-synthesized. Takes whose request is unchanged in clips/clips.json are reused, so a
//    re-run makes zero API calls.
// 3. Lays the clips out with seeded random gaps, adds seeded pink noise where asked, and writes
//    fixtures/sprints/sNN.wav (24 kHz mono PCM16, exactly 30.0 s) plus fixtures/sprints.json.
// Same clips + same src -> byte-identical outputs. No npm dependencies.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readWav, encodeWav, detectLabels, CLIP_RATE } from '../timing/build-fixtures.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.join(HERE, 'fixtures');
const CLIPS_DIR = path.join(FIXTURES, 'clips');
const SPRINTS_DIR = path.join(FIXTURES, 'sprints');
const SRC_FILE = path.join(FIXTURES, 'sprints-src.json');
const META_FILE = path.join(CLIPS_DIR, 'clips.json');
const OUT_FILE = path.join(FIXTURES, 'sprints.json');

const RATE = CLIP_RATE; // 24 kHz everywhere
const DURATION_SEC = 30;
const TOTAL = DURATION_SEC * RATE;
const PEAK_LIMIT = Math.pow(10, -1 / 20); // speech is scaled down if it would peak above -1 dBFS
const MAX_ATTEMPTS = 4; // TTS requests per take before giving up

// Splitting a take into one clip per line.
const SPLIT = {
  frameMs: 10,
  floorDb: -55, // silence threshold never below this (dBFS)
  relDb: 35, // silence = frame below P95(frame dB) - relDb
  speechRelDb: 20, // a segment is speech only if its loudest frame is within 20 dB of P95 ...
  minSpeechMs: 50, // ... and it has >= 50 ms of frames above the silence threshold
  candidateGapMs: 100, // silences this long between speech segments are candidate line breaks
  minLineGapMs: 200, // every chosen line break must be at least this long ...
  margin: 0.65, // ... and the longest unchosen silence at most 0.65 x the shortest chosen one
  leadMs: 80, // a clip keeps up to this much audio before its first active frame ...
  tailMs: 150, // ... and after its last (never more than half the pause to the next line)
  fadeMs: 5,
};

// ---------------------------------------------------------------------------------------------
// Small helpers

const r3 = (v) => Math.round(v * 1000) / 1000;
const pad2 = (n) => String(n).padStart(2, '0');
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function writeIfChanged(file, data) {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
  if (fs.existsSync(file) && Buffer.compare(fs.readFileSync(file), buf) === 0) return false;
  fs.writeFileSync(file, buf);
  return true;
}

function floatToInt16(x) {
  const out = new Int16Array(x.length);
  for (let i = 0; i < x.length; i++) {
    const v = Math.round(x[i] * 32768);
    out[i] = v > 32767 ? 32767 : v < -32768 ? -32768 : v;
  }
  return out;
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

// Pink noise: seeded white noise through Paul Kellet's refined pinking filter, mean removed.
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
  let m = 0;
  for (let i = 0; i < n; i++) m += out[i];
  m /= n;
  for (let i = 0; i < n; i++) out[i] -= m;
  return out;
}

function rms(x) {
  let e = 0;
  for (let i = 0; i < x.length; i++) e += x[i] * x[i];
  return Math.sqrt(e / (x.length || 1));
}

// ---------------------------------------------------------------------------------------------
// Hand-count tags

// Same item = same words after lower-casing, dropping punctuation and a leading article, and
// reducing the last word to a singular form (apples -> apple, peaches -> peach, berries -> berry).
export function itemKey(text) {
  let t = text.toLowerCase().replace(/[^a-z0-9+#\s]/g, ' ').replace(/\s+/g, ' ').trim();
  t = t.replace(/^(a|an|the) /, '');
  const words = t.split(' ');
  let w = words[words.length - 1];
  if (/[^aeiou]ies$/.test(w)) w = w.slice(0, -3) + 'y';
  else if (/(s|x|z|ch|sh)es$/.test(w)) w = w.slice(0, -2);
  else if (/[^s]s$/.test(w) && w.length > 3) w = w.slice(0, -1);
  words[words.length - 1] = w;
  return words.join(' ');
}

function parseEntry(entry) {
  if (typeof entry !== 'string' || !entry.trim()) throw new Error(`bad script entry ${JSON.stringify(entry)}`);
  if (entry.startsWith('~')) return { text: entry.slice(1).trim(), valid: false, filler: true };
  if (entry.startsWith('!')) return { text: entry.slice(1).trim(), valid: false, filler: false };
  return { text: entry.trim(), valid: true, filler: false };
}

export function tagSprint(s) {
  const items = s.script.map(parseEntry);
  const firstByKey = new Map();
  items.forEach((it, i) => {
    it.duplicateOf = null;
    if (it.filler) return;
    const k = itemKey(it.text);
    if (firstByKey.has(k)) it.duplicateOf = firstByKey.get(k);
    else firstByKey.set(k, i);
  });
  const counts = {
    items: items.filter((it) => !it.filler).length,
    distinctValid: items.filter((it) => it.valid && it.duplicateOf === null).length,
    duplicates: items.filter((it) => it.duplicateOf !== null).length,
    invalid: items.filter((it) => !it.filler && !it.valid).length,
    fillers: items.filter((it) => it.filler).length,
  };
  return { items, counts };
}

// ---------------------------------------------------------------------------------------------
// TTS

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

const lineText = (text) => {
  const t = text.charAt(0).toUpperCase() + text.slice(1);
  return /[.!?]$/.test(t) ? t : `${t}.`;
};

// Split a take (Float64Array at 24 kHz) into one clip per line, or say why it cannot be split.
export function splitTake(x, lines) {
  const hop = (SPLIT.frameMs / 1000) * RATE;
  const n = Math.floor(x.length / hop);
  const db = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    let e = 0;
    for (let i = k * hop; i < (k + 1) * hop; i++) e += x[i] * x[i];
    db[k] = 10 * Math.log10(e / hop + 1e-12);
  }
  const sorted = Float64Array.from(db).sort();
  const p95 = sorted[Math.max(0, Math.ceil(0.95 * n) - 1)];
  const thr = Math.max(SPLIT.floorDb, p95 - SPLIT.relDb);

  // active runs -> segments (runs closer than candidateGapMs) -> speech segments
  const candGap = SPLIT.candidateGapMs / SPLIT.frameMs;
  const segs = [];
  for (let k = 0; k < n; k++) {
    if (db[k] <= thr) continue;
    const last = segs[segs.length - 1];
    if (last && k - last.b < candGap) {
      last.b = k + 1;
      last.active++;
      last.peak = Math.max(last.peak, db[k]);
    } else {
      segs.push({ a: k, b: k + 1, active: 1, peak: db[k] });
    }
  }
  const speech = segs.filter((s) => s.peak >= p95 - SPLIT.speechRelDb && s.active * SPLIT.frameMs >= SPLIT.minSpeechMs);
  const describe = () => speech.map((s) => `${((s.a * hop) / RATE).toFixed(2)}-${((s.b * hop) / RATE).toFixed(2)}`).join(' ');
  if (speech.length < lines.length) return { why: `${speech.length} spoken segments for ${lines.length} lines [${describe()}]` };

  // the lines.length - 1 longest pauses are the line breaks
  const gaps = speech.slice(1).map((s, i) => ({ i, len: s.a - speech[i].b }));
  const ranked = [...gaps].sort((p, q) => q.len - p.len || p.i - q.i);
  const chosen = ranked.slice(0, lines.length - 1);
  const rest = ranked.slice(lines.length - 1);
  const minChosen = chosen.length ? chosen[chosen.length - 1].len : Infinity;
  const maxRest = rest.length ? rest[0].len : 0;
  if (chosen.length && minChosen * SPLIT.frameMs < SPLIT.minLineGapMs) {
    return { why: `shortest line break ${minChosen * SPLIT.frameMs} ms < ${SPLIT.minLineGapMs} ms [${describe()}]` };
  }
  if (maxRest > SPLIT.margin * minChosen) {
    return { why: `ambiguous pauses: a ${maxRest * SPLIT.frameMs} ms pause inside a line vs a ${minChosen * SPLIT.frameMs} ms line break [${describe()}]` };
  }
  const breaks = new Set(chosen.map((g) => g.i));
  const ranges = [];
  let cur = { a: speech[0].a, b: speech[0].b };
  for (let i = 1; i < speech.length; i++) {
    if (breaks.has(i - 1)) {
      ranges.push(cur);
      cur = { a: speech[i].a, b: speech[i].b };
    } else {
      cur.b = speech[i].b;
    }
  }
  ranges.push(cur);

  // plausibility: speech duration against the line's length
  for (const [i, r] of ranges.entries()) {
    const d = ((r.b - r.a) * SPLIT.frameMs) / 1000;
    const c = lines[i].replace(/[^a-z]/gi, '').length;
    if (d < 0.12 || d < 0.03 * c || d > 0.5 + 0.12 * c) {
      return { why: `line ${i + 1} "${lines[i]}" lasts ${d.toFixed(2)} s, implausible for its length [${describe()}]` };
    }
  }

  // cut clips: up to leadMs / tailMs of the surrounding pause, never more than half of it
  const lead = (SPLIT.leadMs / 1000) * RATE;
  const tail = (SPLIT.tailMs / 1000) * RATE;
  const fade = (SPLIT.fadeMs / 1000) * RATE;
  return {
    clips: ranges.map((r, i) => {
      const a = r.a * hop;
      const b = r.b * hop;
      const prevEnd = i > 0 ? ranges[i - 1].b * hop : null;
      const nextStart = i + 1 < ranges.length ? ranges[i + 1].a * hop : null;
      const s = prevEnd === null ? Math.max(0, a - lead) : a - Math.min(lead, Math.floor((a - prevEnd) / 2));
      const e = nextStart === null ? Math.min(x.length, b + tail) : b + Math.min(tail, Math.floor((nextStart - b) / 2));
      const y = x.slice(s, e);
      for (let j = 0; j < fade; j++) {
        const g = 0.5 - 0.5 * Math.cos((Math.PI * (j + 0.5)) / fade);
        y[j] *= g;
        y[y.length - 1 - j] *= g;
      }
      return y;
    }),
    p95Db: p95,
    breaksMs: chosen.map((g) => g.len * SPLIT.frameMs).sort((p, q) => p - q),
    maxInLinePauseMs: maxRest * SPLIT.frameMs,
  };
}

// Lines are spread over takes of at most maxLinesPerTake (balanced). TTS tends to drop a line that
// repeats an earlier one in the same request ("apple ... apples"), so a take never holds two lines
// with the same item key (or the same filler): a repeat goes to a later take.
function takesOf(sprint, D) {
  const lines = sprint.items.map((it) => it.text);
  const maxLines = sprint.maxLinesPerTake ?? D.maxLinesPerTake;
  const cap = Math.ceil(lines.length / Math.ceil(lines.length / maxLines));
  const groups = [];
  lines.forEach((text, i) => {
    const k = itemKey(text);
    let g = groups.find((gr) => gr.idx.length < cap && !gr.keys.has(k));
    if (!g) groups.push((g = { idx: [], keys: new Set() }));
    g.idx.push(i);
    g.keys.add(k);
  });
  const style = D.styles[sprint.style];
  return groups.map(({ idx }, t) => ({
    key: `s${pad2(sprint.id)}-t${t + 1}`,
    sprintId: sprint.id,
    lineIdx: idx,
    lines: idx.map((i) => lines[i]),
    clips: idx.map((i) => `s${pad2(sprint.id)}/c${pad2(i + 1)}.wav`),
    model: D.model,
    voice: sprint.voice,
    fallbackVoices: D.fallbackVoices.filter((v) => v !== sprint.voice),
    instructions: `${style.instructions} ${D.ttsSuffix}`,
    input: idx.map((i) => lineText(lines[i])).join('\n'),
  }));
}

async function synthesizeTake(t) {
  let voice = null;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    let pcm = null;
    for (const v of voice ? [voice] : [t.voice, ...t.fallbackVoices]) {
      try {
        pcm = await tts({ model: t.model, voice: v, input: t.input, instructions: t.instructions });
        voice = v;
        break;
      } catch (e) {
        if (e.status === 400 && /voice/i.test(e.body ?? '')) {
          console.warn(`! voice "${v}" rejected for ${t.key}: ${e.body.slice(0, 160)}`);
          continue;
        }
        throw e;
      }
    }
    if (!pcm) throw new Error(`${t.key}: every voice was rejected`);
    const x = new Float64Array(pcm.length / 2);
    for (let i = 0; i < x.length; i++) x[i] = pcm.readInt16LE(i * 2) / 32768;
    const r = splitTake(x, t.lines);
    if (r.clips) return { ...r, voice, attempt, takeSec: x.length / RATE };
    console.warn(`! ${t.key} attempt ${attempt}: ${r.why}`);
  }
  throw new Error(`${t.key}: could not split into ${t.lines.length} lines after ${MAX_ATTEMPTS} attempts; edit its lines in sprints-src.json`);
}

async function ensureTakes(takes, meta) {
  const todo = takes.filter((t) => {
    const m = meta[t.key];
    const same = m && m.model === t.model && m.requestedVoice === t.voice && m.instructions === t.instructions && m.input === t.input;
    return !(same && t.clips.every((c) => fs.existsSync(path.join(CLIPS_DIR, c))));
  });
  if (!todo.length) return;
  console.log(`Synthesizing ${todo.length} take(s) with ${todo[0].model} ...`);
  const errors = [];
  let next = 0;
  async function worker() {
    while (next < todo.length) {
      const t = todo[next++];
      let r;
      try {
        r = await synthesizeTake(t);
      } catch (e) {
        errors.push(e.message);
        continue;
      }
      fs.mkdirSync(path.join(CLIPS_DIR, `s${pad2(t.sprintId)}`), { recursive: true });
      r.clips.forEach((y, i) => fs.writeFileSync(path.join(CLIPS_DIR, t.clips[i]), encodeWav(floatToInt16(y), RATE)));
      meta[t.key] = {
        model: t.model,
        requestedVoice: t.voice,
        voice: r.voice,
        instructions: t.instructions,
        input: t.input,
        clips: t.clips,
        attempts: r.attempt,
        takeSec: r3(r.takeSec),
        lineBreaksMs: r.breaksMs,
        maxInLinePauseMs: r.maxInLinePauseMs,
      };
      console.log(`  ${t.key}  voice=${r.voice}  ${t.lines.length} lines  ${r.takeSec.toFixed(1)} s  attempt ${r.attempt}`);
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()]);
  if (errors.length) throw new Error(errors.join('\n'));
}

// ---------------------------------------------------------------------------------------------
// Assembly

function uniform(rnd, [lo, hi]) {
  return lo + (hi - lo) * rnd();
}

function assemble(sprint, D, meta) {
  const style = D.styles[sprint.style];
  const levelDb = sprint.levelDb ?? D.levelDb;
  const target = Math.pow(10, levelDb / 20);
  const takes = takesOf(sprint, D);

  // clips with their speech span (2 ms RMS windows, see detectLabels in tests/timing)
  const clips = sprint.items.map((it, i) => {
    const file = `s${pad2(sprint.id)}/c${pad2(i + 1)}.wav`;
    const w = readWav(path.join(CLIPS_DIR, file));
    if (w.sampleRate !== RATE) throw new Error(`${file}: expected ${RATE} Hz`);
    const lab = detectLabels(w.samples, RATE);
    return { file, x: w.samples, onset: lab.onsetSample, end: lab.speechEndSample, activeRms: lab.activeRms };
  });

  // per-take gain: the take's active-speech RMS goes to levelDb
  const gain = new Float64Array(clips.length);
  for (const t of takes) {
    let e = 0;
    let len = 0;
    for (const i of t.lineIdx) {
      const c = clips[i];
      e += c.activeRms * c.activeRms * (c.end - c.onset);
      len += c.end - c.onset;
    }
    const g = target / Math.sqrt(e / len);
    for (const i of t.lineIdx) gain[i] = g;
  }

  // timeline: seeded gaps between one clip's speech end and the next clip's speech onset
  const seed = (0x5ce1a000 + (sprint.seed ?? sprint.id) * 7919) >>> 0;
  const rnd = mulberry32(seed);
  const spans = [];
  let prevEnd = 0;
  sprint.items.forEach((it, i) => {
    let gapSec;
    if (i === 0) gapSec = uniform(rnd, D.leadSilenceSec);
    else if (sprint.items[i - 1].filler) gapSec = uniform(rnd, D.afterFillerGapSec);
    else {
      gapSec = uniform(rnd, style.gapSec);
      if (rnd() < style.thinkChance) gapSec = uniform(rnd, style.thinkSec);
    }
    const onset = prevEnd + Math.round(gapSec * RATE);
    const end = onset + clips[i].end - clips[i].onset;
    spans.push({ onset, end, clipStart: onset - clips[i].onset });
    prevEnd = end;
  });
  const last = spans[spans.length - 1];
  const lastClipEnd = last.clipStart + clips[clips.length - 1].x.length;
  const limit = TOTAL - Math.round(D.endMarginSec * RATE);
  if (last.end > limit || lastClipEnd > TOTAL) {
    throw new Error(`sprint ${sprint.id}: speech ends at ${(last.end / RATE).toFixed(2)} s, past ${(limit / RATE).toFixed(2)} s; shorten its script (or set "seed")`);
  }

  // mix speech, cap its peak, add noise
  const speech = new Float64Array(TOTAL);
  clips.forEach((c, i) => {
    const s0 = spans[i].clipStart;
    for (let j = 0; j < c.x.length; j++) speech[s0 + j] += c.x[j] * gain[i];
  });
  let peak = 0;
  for (let i = 0; i < TOTAL; i++) peak = Math.max(peak, Math.abs(speech[i]));
  const cap = peak > PEAK_LIMIT ? PEAK_LIMIT / peak : 1;
  if (cap !== 1) for (let i = 0; i < TOTAL; i++) speech[i] *= cap;
  const out = speech;
  if (sprint.noise) {
    if (sprint.noise.type !== 'pink') throw new Error(`sprint ${sprint.id}: unknown noise type ${sprint.noise.type}`);
    const nz = pinkNoise(TOTAL, (seed ^ 0x9e3779b9) >>> 0);
    const g = (target * cap) / Math.pow(10, sprint.noise.snrDb / 20) / rms(nz);
    for (let i = 0; i < TOTAL; i++) out[i] += nz[i] * g;
  }
  let outPeak = 0;
  for (let i = 0; i < TOTAL; i++) outPeak = Math.max(outPeak, Math.abs(out[i]));
  const int16 = floatToInt16(out);
  let clipped = 0;
  for (let i = 0; i < int16.length; i++) if (int16[i] >= 32767 || int16[i] <= -32768) clipped++;
  if (clipped) throw new Error(`sprint ${sprint.id}: ${clipped} clipped samples`);

  const voices = [...new Set(takes.map((t) => meta[t.key].voice))];
  return {
    wav: encodeWav(int16, RATE),
    entry: {
      id: sprint.id,
      file: `sprints/s${pad2(sprint.id)}.wav`,
      category: sprint.category,
      voice: voices.join('+'),
      style: sprint.style,
      instructions: takes[0].instructions,
      levelDb: r3(levelDb + 20 * Math.log10(cap)),
      noise: sprint.noise ? { type: sprint.noise.type, snrDb: sprint.noise.snrDb } : null,
      script: sprint.items.map((it) => it.text).join(', '),
      handCount: sprint.handCount,
      counts: sprint.counts,
      items: sprint.items.map((it, i) => ({
        text: it.text,
        valid: it.valid,
        filler: it.filler,
        duplicateOf: it.duplicateOf,
        start: r3(spans[i].onset / RATE),
        end: r3(spans[i].end / RATE),
      })),
      spokenSpans: spans.map((s) => [r3(s.onset / RATE), r3(s.end / RATE)]),
    },
    peakDb: 20 * Math.log10(outPeak),
    lastEndSec: last.end / RATE,
  };
}

// ---------------------------------------------------------------------------------------------

async function main() {
  const src = JSON.parse(fs.readFileSync(SRC_FILE, 'utf8'));
  const D = src.defaults;
  fs.mkdirSync(CLIPS_DIR, { recursive: true });
  fs.mkdirSync(SPRINTS_DIR, { recursive: true });

  // ---- 1. tags and hand-count check
  const seen = new Set();
  const sprints = src.sprints.map((s) => {
    if (!Number.isInteger(s.id) || seen.has(s.id)) throw new Error(`sprint ids must be unique integers (${s.id})`);
    seen.add(s.id);
    if (!D.styles[s.style]) throw new Error(`sprint ${s.id}: unknown style ${s.style}`);
    if (!s.script?.length) throw new Error(`sprint ${s.id}: empty script`);
    const { items, counts } = tagSprint(s);
    if (counts.distinctValid !== s.handCount) {
      throw new Error(`sprint ${s.id}: handCount ${s.handCount} but the tags give ${counts.distinctValid} distinct valid items`);
    }
    return { ...s, items, counts };
  });

  // ---- 2. takes
  const meta = fs.existsSync(META_FILE) ? JSON.parse(fs.readFileSync(META_FILE, 'utf8')) : {};
  const takes = sprints.flatMap((s) => takesOf(s, D));
  try {
    await ensureTakes(takes, meta);
  } finally {
    const keep = new Set(takes.map((t) => t.key));
    const sorted = Object.fromEntries(Object.keys(meta).filter((k) => keep.has(k)).sort().map((k) => [k, meta[k]]));
    writeIfChanged(META_FILE, JSON.stringify(sorted, null, 2) + '\n');
  }
  // drop clip files no take refers to any more
  const used = new Set(takes.flatMap((t) => t.clips));
  for (const dir of fs.readdirSync(CLIPS_DIR, { withFileTypes: true })) {
    if (!dir.isDirectory() || !/^s\d+$/.test(dir.name)) continue;
    for (const f of fs.readdirSync(path.join(CLIPS_DIR, dir.name))) {
      if (!used.has(`${dir.name}/${f}`)) fs.rmSync(path.join(CLIPS_DIR, dir.name, f));
    }
  }

  // ---- 3. sprints
  const results = sprints.map((s) => assemble(s, D, meta));
  const hashes = [];
  for (const r of results) {
    writeIfChanged(path.join(FIXTURES, r.entry.file), r.wav);
    hashes.push(`${sha256(r.wav)}  ${r.entry.file}`);
  }
  const manifest = {
    sampleRate: RATE,
    durationSec: DURATION_SEC,
    handCountRule:
      'handCount = number of distinct valid items. Items are the same when they match after lower-casing, dropping a leading article (a/an/the) and singular/plural; a repeat points to its first occurrence with duplicateOf (an index into items). Fillers (filler: true) and invalid items count zero.',
    sprints: results.map((r) => r.entry),
  };
  const manifestText = JSON.stringify(manifest, null, 2) + '\n';
  writeIfChanged(OUT_FILE, manifestText);

  // ---- 4. report
  console.log('\n id | category                     | voice   | style    | items | hand | dup | inv | fill | noise    | level | speech ends | peak');
  for (const r of results) {
    const e = r.entry;
    const c = e.counts;
    console.log(
      ` ${pad2(e.id)} | ${e.category.padEnd(28)} | ${e.voice.padEnd(7)} | ${e.style.padEnd(8)} | ${String(c.items).padStart(5)} | ${String(e.handCount).padStart(4)} | ` +
        `${String(c.duplicates).padStart(3)} | ${String(c.invalid).padStart(3)} | ${String(c.fillers).padStart(4)} | ${(e.noise ? `pink ${e.noise.snrDb}` : 'clean').padEnd(8)} | ` +
        `${e.levelDb.toFixed(1).padStart(5)} | ${r.lastEndSec.toFixed(2).padStart(9)} s | ${r.peakDb.toFixed(1)} dBFS`,
    );
  }
  console.log(`\nsprints.json sha256 ${sha256(Buffer.from(manifestText))}`);
  console.log(`all WAVs sha256 ${sha256(Buffer.from(hashes.join('\n')))} (${results.length} files, ${TOTAL} samples each)`);
  console.log(`API calls this run: ${apiCalls}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((e) => {
    console.error(e);
    console.error(`API calls this run: ${apiCalls}`);
    process.exit(1);
  });
}
