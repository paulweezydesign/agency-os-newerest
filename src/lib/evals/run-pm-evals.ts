/**
 * The one way the app reaches the eval sandbox (ADR-0011). Each scenario runs
 * the real Project Manager agent, tools and model against a throwaway
 * in-memory AgencyOS built for that scenario alone, so an eval chat can never
 * read or change real Clients, Projects or Tasks, open a pull request or send
 * anything. Nothing else in the app may import from src/testing/.
 */
import type { EnvSource } from "@/lib/integrations/registry";
import type { EvalReport } from "@/testing/evals/pm/report";
import { runPmSuite } from "@/testing/evals/pm/run-suite";

export const DEFAULT_EVAL_MODEL = "openai/gpt-4o-mini";

/** The model the beta's chat uses, so the eval tests what the operator gets. */
export const evalModelFor = (env: EnvSource): string =>
  env.MASTRA_MODEL?.trim() || DEFAULT_EVAL_MODEL;

export type RunPmEvals = (input: { model: string }) => Promise<EvalReport>;

/** One trial per scenario, graded for teammate tone by the same model. */
export const runPmEvalsInSandbox: RunPmEvals = ({ model }) =>
  runPmSuite({ model, judge: model, trials: 1, concurrency: 6 });
