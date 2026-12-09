import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { it } from "vitest";
import { PLAN_MODEL, buildBank } from "@/lib/plan/openai";

/**
 * Compares question-bank models on the same job description (cost, latency,
 * output). Run per model: VOCAL_WARMUP_PLAN_MODEL=<model> NODE_USE_ENV_PROXY=1
 * npx vitest run --config vitest.gate.config.mts tests/plan
 */
const PRICE: Record<string, [number, number]> = {
  "gpt-6-astra": [10, 50],
  "gpt-6.1-terra": [1, 5],
  "gpt-6-luna": [0.1, 0.5],
  "gpt-6-sol": [2, 10],
};

it(`plan with ${PLAN_MODEL}`, async () => {
  const jd = readFileSync(join(__dirname, "sample-jd.txt"), "utf8");
  const { bank, usage, ms } = await buildBank(process.env.OPENAI_API_KEY || "sk-dummy", "interview", jd);
  const [pi, po] = PRICE[PLAN_MODEL] ?? [0, 0];
  const cost = usage ? (usage.input_tokens * pi + usage.output_tokens * po) / 1e6 : null;
  mkdirSync(join(__dirname, "results"), { recursive: true });
  writeFileSync(join(__dirname, "results", `${PLAN_MODEL}.json`), JSON.stringify({ model: PLAN_MODEL, ms, usage, costUsd: cost, bank }, null, 2));
  console.log(`${PLAN_MODEL}: ${ms} ms, ${usage?.input_tokens} in / ${usage?.output_tokens} out, $${cost?.toFixed(4)}, ${bank.questions.length} questions`);
});
