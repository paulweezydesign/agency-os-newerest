/**
 * The one way the app reaches the eval sandbox (ADR-0011). Each scenario runs
 * the real Project Manager agent, tools and model against a throwaway
 * in-memory AgencyOS built for that scenario alone, so an eval chat can never
 * read or change real Clients, Projects or Tasks, open a pull request or send
 * anything. Nothing else in the app may import from src/testing/.
 */
import type { EnvSource } from "@/lib/integrations/registry";
import { readLlmProvider, resolveModelId, toModelConfig, type LlmProvider } from "@/lib/llm/model";
import type { EvalReport } from "@/testing/evals/pm/report";
import { runPmSuite } from "@/testing/evals/pm/run-suite";

/**
 * The model and provider the live Project Manager chat uses
 * (MASTRA_MODEL_PROJECT_MANAGER, then MASTRA_MODEL, then gpt-4o-mini; through
 * AI Gateway when LLM_PROVIDER=gateway), so the eval tests what the operator gets.
 */
export const evalModelFor = (env: EnvSource): { model: string; provider: LlmProvider } => ({
  model: resolveModelId("project-manager", env),
  provider: readLlmProvider(env),
});

export type RunPmEvals = (input: { model: string; provider: LlmProvider }) => Promise<EvalReport>;

/** One trial per scenario, graded for teammate tone by the same model. */
export const runPmEvalsInSandbox: RunPmEvals = ({ model, provider }) => {
  const config = toModelConfig(model, { LLM_PROVIDER: provider });
  return runPmSuite({
    model: config,
    label: provider === "gateway" ? `${model} via gateway` : model,
    judge: config,
    trials: 1,
    concurrency: 6,
  });
};
