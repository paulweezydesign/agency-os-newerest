import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { gateway } from "@ai-sdk/gateway";
import { describe, expect, it } from "vitest";
import { isGatewayReachable, readLlmProvider, resolveModelId } from "@/lib/llm/model";
import { toMarkdown } from "./report";
import { runPmSuite } from "./run-suite";
import { PM_SCENARIOS } from "./scenarios";

/**
 * Runs every Project Manager scenario against the real model. Start it with
 * `npm run eval:pm`. Settings, all optional:
 *   EVAL_MODEL          model id, default MASTRA_MODEL or openai/gpt-4o-mini (what the beta uses)
 *   LLM_PROVIDER        "gateway" runs the same model through Vercel AI Gateway
 *                       (needs AI_GATEWAY_API_KEY locally), to compare with "openai"
 *   EVAL_TRIALS         runs per scenario, default 3 (models vary run to run)
 *   EVAL_SCENARIOS      comma-separated scenario ids to run, default all
 *   EVAL_MIN_PASS_RATE  fail the run below this share, such as 0.8
 * Results go to evals/results/ as JSON (full transcripts) and Markdown.
 */
const modelId = process.env.EVAL_MODEL?.trim() || resolveModelId("project-manager");
const provider = readLlmProvider();
const model = provider === "gateway" ? gateway(modelId) : modelId;
const label = `${modelId} via ${provider}`;
const trials = Math.max(1, Number(process.env.EVAL_TRIALS ?? 3) || 3);
const only = (process.env.EVAL_SCENARIOS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const minPassRate = process.env.EVAL_MIN_PASS_RATE ? Number(process.env.EVAL_MIN_PASS_RATE) : null;
const scenarios = only.length > 0 ? PM_SCENARIOS.filter((s) => only.includes(s.id)) : PM_SCENARIOS;
const hasKey = provider === "gateway" ? isGatewayReachable() : Boolean(process.env.OPENAI_API_KEY?.trim());

describe.skipIf(!hasKey)("Project Manager evals", () => {
  it(`runs ${scenarios.length} scenarios × ${trials} on ${label}`, async () => {
    const report = await runPmSuite({
      model,
      label,
      judge: model,
      trials,
      only,
      onRun: (run) =>
        console.log(`${run.pass ? "PASS" : "FAIL"} ${run.scenarioId} (${(run.ms / 1000).toFixed(1)}s)`),
    });
    const markdown = toMarkdown(report);

    const dir = path.resolve(process.cwd(), "evals/results");
    await mkdir(dir, { recursive: true });
    const stamp = report.startedAt.replace(/[:.]/g, "-");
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
  console.warn(
    provider === "gateway"
      ? "Project Manager evals skipped: set AI_GATEWAY_API_KEY (for example in .env.local) to run them through the gateway."
      : "Project Manager evals skipped: set OPENAI_API_KEY (for example in .env.local) to run them.",
  );
}
