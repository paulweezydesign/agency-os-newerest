import type { MastraModelConfig } from "@mastra/core/llm";
import { buildReport, type EvalReport } from "./report";
import { runScenario, type ScenarioRun } from "./run-scenario";
import { PM_SCENARIOS, type Scenario } from "./scenarios";

export type SuiteOptions = {
  /** The model the Project Manager runs on: an id such as "openai/gpt-4o-mini", or a gateway model. */
  model: MastraModelConfig;
  /** How the report names the model; defaults to the model id. */
  label?: string;
  /** Grades teammate tone; leave out to skip it. */
  judge?: MastraModelConfig;
  trials?: number;
  /** Scenario ids to run; all when empty. */
  only?: string[];
  concurrency?: number;
  onRun?: (run: ScenarioRun) => void;
};

/** Runs the Project Manager scenarios and summarises them. */
export const runPmSuite = async ({
  model,
  label,
  judge,
  trials = 1,
  only = [],
  concurrency = 4,
  onRun,
}: SuiteOptions): Promise<EvalReport> => {
  const startedAt = new Date().toISOString();
  const scenarios: Scenario[] =
    only.length > 0 ? PM_SCENARIOS.filter((s) => only.includes(s.id)) : PM_SCENARIOS;
  const jobs = scenarios.flatMap((s) => Array.from({ length: trials }, () => s));
  const runs: ScenarioRun[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, jobs.length) }, async () => {
      while (next < jobs.length) {
        const run = await runScenario(jobs[next++], { model, judge });
        runs.push(run);
        onRun?.(run);
      }
    }),
  );
  const name = label ?? (typeof model === "string" ? model : "custom model");
  return buildReport(scenarios, runs, { model: name, startedAt, trials });
};
