// Suggests scoring thresholds from real sessions ("Download my numbers" files).
//
//   node scripts/calibrate.mjs vocal-warmup-numbers-*.json
//
// The defaults (T_fast 0.5 s, T_slow 3.0 s, pace 120–170 wpm, long pause 2.0 s,
// 8 items per 30 s) are starting values; calibrate them on at least 10 real
// sessions before changing what users see.
import { readFileSync } from "node:fs";

const files = process.argv.slice(2);
if (!files.length) {
  console.error("usage: node scripts/calibrate.mjs <export.json> [...]");
  process.exit(1);
}
const sessions = files.flatMap((f) => JSON.parse(readFileSync(f, "utf8")).sessions ?? []);
const q = (xs, p) => {
  const a = [...xs].sort((x, y) => x - y);
  if (!a.length) return null;
  const i = (a.length - 1) * p;
  const lo = Math.floor(i);
  return +(a[lo] + (a[Math.ceil(i)] - a[lo]) * (i - lo)).toFixed(2);
};
const median = (xs) => q(xs, 0.5);

const finalRounds = new Set(["game", "lockin", null]);
const perSession = sessions.map((s) => {
  const fin = s.answers.filter((a) => finalRounds.has(a.round));
  const words = fin.filter((a) => a.words !== null).reduce((x, a) => x + a.words, 0);
  const wordSec = fin.filter((a) => a.words !== null).reduce((x, a) => x + a.speechSec, 0);
  const speech = fin.reduce((x, a) => x + a.speechSec, 0);
  const pauses = fin.reduce((x, a) => x + a.longPauses, 0);
  return {
    mode: s.mode,
    medianStart: median(fin.map((a) => a.responseSec)),
    round1Start: median(s.answers.filter((a) => a.round === "loosen").map((a) => a.responseSec)),
    wpm: wordSec >= 10 ? +((words / wordSec) * 60).toFixed(0) : null,
    pausesPerMin: speech >= 20 ? +(pauses / (speech / 60)).toFixed(2) : null,
    sprintPer30: s.sprints.map((x) => +(x.count * (30 / x.durationSec)).toFixed(1)),
  };
});

const medians = perSession.map((s) => s.medianStart).filter((x) => x !== null);
const wpms = perSession.map((s) => s.wpm).filter((x) => x !== null);
const ppm = perSession.map((s) => s.pausesPerMin).filter((x) => x !== null);
const sprints = perSession.flatMap((s) => s.sprintPer30);

console.table(perSession);
const suggest = {
  sessions: sessions.length,
  enough: sessions.length >= 10,
  tFast: q(medians, 0.1),
  tSlow: q(medians, 0.9),
  paceBand: [q(wpms, 0.25), q(wpms, 0.75)],
  pausesPerMinZero: ppm.length ? Math.max(2, +(q(ppm, 0.9) * 1.5).toFixed(1)) : null,
  recallPer30s: q(sprints, 0.75),
  why: {
    tFast: "10th percentile of session median start times: the quick end of real sessions scores 100",
    tSlow: "90th percentile: the slow end scores 0, so most sessions land in between",
    paceBand: "middle half of measured speaking rates",
    pausesPerMinZero: "1.5 × the 90th percentile, so ordinary pausing never zeroes Flow",
    recallPer30s: "75th percentile of sprint counts, so a strong sprint reaches 100",
  },
};
console.log(JSON.stringify(suggest, null, 2));
if (!suggest.enough) console.log(`\nOnly ${sessions.length} session(s): treat these as hints. The spec asks for at least 10.`);
