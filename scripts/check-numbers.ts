// Checks "Download my numbers" files for the glitches real sessions have shown:
// answers that were never measured, an opening that wasn't caught or was cut
// into, long answers never moved on, too few answers for a score, a late end.
// Each session is checked as it ran and as today's code would decide on the
// same sounds. Exits 1 if today's code still gets something wrong.
//
//   npx tsx scripts/check-numbers.ts <file.json> [more files] [--last] [--json]
//
// --last checks only each file's most recent session.
import { readFileSync } from "node:fs";
import { checkFile, formatReport, openProblems } from "@/lib/check/findings";
import type { NumbersFile } from "@/lib/check/session";

const args = process.argv.slice(2);
const files = args.filter((a) => !a.startsWith("--"));
if (!files.length) {
  console.error("usage: npx tsx scripts/check-numbers.ts <file.json> [more files] [--last] [--json]");
  process.exit(2);
}
let open = 0;
const all = [];
for (const path of files) {
  const file = JSON.parse(readFileSync(path, "utf8")) as NumbersFile;
  if (!Array.isArray(file.sessions)) throw new Error(`${path}: not a "Download my numbers" file`);
  // The export lists sessions oldest first.
  if (args.includes("--last")) file.sessions = file.sessions.slice(-1);
  const reports = checkFile(file);
  open += reports.reduce((n, r) => n + openProblems(r).length, 0);
  all.push({ file: path, reports });
  if (!args.includes("--json")) {
    if (files.length > 1) console.log(`== ${path}\n`);
    console.log(formatReport(reports));
  }
}
if (args.includes("--json")) console.log(JSON.stringify(all, null, 2));
else console.log(open ? `${open} problem${open === 1 ? "" : "s"} with today's code.` : "No problems with today's code.");
process.exit(open ? 1 : 0);
