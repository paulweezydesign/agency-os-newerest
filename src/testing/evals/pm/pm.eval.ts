import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildReport, toMarkdown } from "./report";
import { runScenario, type ScenarioRun } from "./run-scenario";
import { PM_SCENARIOS } from "./scenarios";

/**
 * Runs every Project Manager scenario against the real model. Start it with
 * `npm run eval:pm`. Settings, all optional:
 *   EVAL_MODEL          model id, default MASTRA_MODEL or openai/gpt-4o-mini (what the beta uses)
 *   EVAL_TRIALS         runs per scenario, default 3 (models vary run to run)
 *   EVAL_SCENARIOS      comma-separated scenario ids to run, default all
 *   EVAL_MIN_PASS_RATE  fail the run below this share, such as 0.8
 * Results go to evals/results/ as JSON (full transcripts) and Markdown.
 */
const model = process.env.EVAL_MODEL || process.env.MASTRA_MODEL || "openai/gpt-4o-mini";
const trials = Math.max(1, Number(process.env.EVAL_TRIALS ?? 3) || 3);
const only = (process.env.EVAL_SCENARIOS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const minPassRate = process.env.EVAL_MIN_PASS_RATE ? Number(process.env.EVAL_MIN_PASS_RATE) : null;
const scenarios = only.length > 0 ? PM_SCENARIOS.filter((s) => only.includes(s.id)) : PM_SCENARIOS;
const hasKey = Boolean(process.env.OPENAI_API_KEY?.trim());

const CONCURRENCY = 4;

const runAll = async () => {
  const jobs = scenarios.flatMap((s) => Array.from({ length: trials }, () => s));
  const runs: ScenarioRun[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, jobs.length) }, async () => {
      while (next < jobs.length) {
        const scenario = jobs[next++];
        const run = await runScenario(scenario, { model });
        runs.push(run);
        console.log(`${run.pass ? "PASS" : "FAIL"} ${scenario.id} (${(run.ms / 1000).toFixed(1)}s)`);
      }
    }),
  );
  return runs;
};

describe.skipIf(!hasKey)("Project Manager evals", () => {
  it(`runs ${scenarios.length} scenarios × ${trials} on ${model}`, async () => {
    const startedAt = new Date().toISOString();
    const runs = await runAll();
    const report = buildReport(scenarios, runs, { model, startedAt, trials });
    const markdown = toMarkdown(report);

    const dir = path.resolve(process.cwd(), "evals/results");
    await mkdir(dir, { recursive: true });
    const stamp = startedAt.replace(/[:.]/g, "-");
    await writeFile(path.join(dir, `pm-${stamp}.json`), JSON.stringify(report, null, 2));
    await writeFile(path.join(dir, `pm-${stamp}.md`), markdown);
    await writeFile(path.join(dir, "pm-latest.md"), markdown);
    console.log(`\n${markdown}\nFull transcripts: evals/results/pm-${stamp}.json`);

    if (minPassRate !== null) {
      expect(report.passRate).toBeGreaterThanOrEqual(minPassRate);
    }
  });
});

if (!hasKey) {
  console.warn("Project Manager evals skipped: set OPENAI_API_KEY (for example in .env.local) to run them.");
}
