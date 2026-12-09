import { ROUND_NAMES, type RoundId } from "@/lib/conductor/plan";
import s from "./seam.module.css";

/**
 * The start-time chart, drawn as a closing zip. One row per answer, first at
 * the top: violet from the left is the question, peach from the right is the
 * answer, and the light between them is the pause before the answer began.
 * It narrows when you warm up. Pure geometry from the measured seconds.
 */

export interface ZipAnswer {
  sec: number;
  round: RoundId | null;
}

/** Pause seconds → width of the light, in a 390-wide box. Pauses past 4 s all look "very wide". */
export function pauseWidth(sec: number): number {
  const k = Math.max(0, Math.min(1, sec / 4));
  return Math.round((10 + 200 * k) * 10) / 10;
}

export function zipRows(answers: ZipAnswer[], height: number, roundGap = 5): { y: number; h: number; left: number; right: number }[] {
  const n = answers.length;
  if (!n) return [];
  let breaks = 0;
  for (let i = 1; i < n; i++) if (answers[i].round !== answers[i - 1].round) breaks++;
  const pitch = (height - breaks * roundGap) / n;
  const h = Math.max(1, pitch - Math.min(2, pitch * 0.25));
  let y = 0;
  return answers.map((a, i) => {
    if (i > 0 && a.round !== answers[i - 1].round) y += roundGap;
    const g = pauseWidth(a.sec);
    const row = { y, h, left: 195 - g / 2, right: 195 + g / 2 };
    y += pitch;
    return row;
  });
}

export function Zip({ answers, height, label, className, table = true }: { answers: ZipAnswer[]; height?: number; label?: string; className?: string; table?: boolean }) {
  if (answers.length < 2) return null;
  const H = height ?? Math.max(120, Math.min(230, answers.length * 9));
  const rows = zipRows(answers, H, height ? 0 : 5);
  const first = answers[0].sec;
  const lastA = answers[answers.length - 1].sec;
  const summary = label ?? `The pause before each of ${answers.length} answers, first at the top. ${first.toFixed(1)} seconds before the first answer, ${lastA.toFixed(1)} before the last.`;
  return (
    <>
      <svg className={className ?? s.zip} viewBox={`0 0 390 ${H}`} preserveAspectRatio="none" style={{ height: H }} role="img" aria-label={summary}>
        <rect width="390" height={H} style={{ fill: "var(--light)" }} />
        {rows.map((r, i) => (
          <g key={i}>
            <rect x="0" y={r.y} width={r.left} height={r.h} style={{ fill: "var(--partner)" }} />
            <rect x={r.right} y={r.y} width={390 - r.right} height={r.h} style={{ fill: "var(--yours)" }} />
          </g>
        ))}
      </svg>
      {table && (
        <table className={s.srOnly}>
          <caption>Pause before each answer</caption>
          <thead>
            <tr>
              <th scope="col">Answer</th>
              <th scope="col">Round</th>
              <th scope="col">Seconds</th>
            </tr>
          </thead>
          <tbody>
            {answers.map((a, i) => (
              <tr key={i}>
                <td>{i + 1}</td>
                <td>{a.round ? ROUND_NAMES[a.round] : ""}</td>
                <td>{a.sec.toFixed(1)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
