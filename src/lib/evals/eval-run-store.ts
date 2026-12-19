import { randomUUID } from "node:crypto";
import type { ScoresStorage } from "@mastra/core/storage";
import type { EvalReport } from "@/testing/evals/pm/report";

/**
 * Eval runs live in Mastra's own score storage (the mastra_scorers
 * collection), so Mastra's tools see them too. Each check of each scenario
 * is one score row; one more row per run, under SUITE_SCORER_ID, carries the
 * whole report and is what the history lists. The tenant goes in
 * organizationId, Mastra's tenancy filter.
 */
export type EvalScoreStore = Pick<ScoresStorage, "saveScore" | "listScoresByScorerId">;

export const SUITE_SCORER_ID = "pm-eval-suite";
const ENTITY = { id: "project-manager", name: "Project Manager" };

export type EvalRun = {
  id: string;
  tenantId: string;
  startedBy: string;
  report: EvalReport;
  createdAt: string;
};

const slug = (name: string) =>
  name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);

export const saveEvalRun = async (
  store: EvalScoreStore,
  { tenantId, startedBy, report }: { tenantId: string; startedBy: string; report: EvalReport },
): Promise<EvalRun> => {
  const runId = randomUUID();
  const common = {
    entityId: ENTITY.id,
    entityType: "AGENT",
    entity: ENTITY,
    runId,
    source: "TEST" as const,
    organizationId: tenantId,
  };

  const perCheck = report.scenarios.flatMap((scenario) =>
    scenario.runs.flatMap((run, trial) => [
      ...run.checks.map((check) =>
        store.saveScore({
          ...common,
          scorerId: `pm-${slug(check.name)}`,
          scorer: { id: `pm-${slug(check.name)}`, name: check.name },
          input: { scenarioId: scenario.id, turns: run.transcript.map((t) => t.operator) },
          output: { replies: run.transcript.map((t) => t.reply) },
          score: check.pass ? 1 : 0,
          reason: check.detail,
          metadata: { scenarioId: scenario.id, trial },
        }),
      ),
      ...Object.entries(run.scores ?? {}).map(([scorerId, { score, reason }]) =>
        store.saveScore({
          ...common,
          scorerId,
          scorer: { id: scorerId },
          input: { scenarioId: scenario.id },
          output: { replies: run.transcript.map((t) => t.reply) },
          score,
          reason,
          metadata: { scenarioId: scenario.id, trial },
        }),
      ),
    ]),
  );
  await Promise.all(perCheck);

  const { score } = await store.saveScore({
    ...common,
    scorerId: SUITE_SCORER_ID,
    scorer: { id: SUITE_SCORER_ID, name: "Project Manager eval suite" },
    output: { passRate: report.passRate, teammateTone: report.teammateTone },
    score: report.passRate,
    reason: `${Math.round(report.passRate * 100)}% of scenarios passed every check on ${report.model}`,
    metadata: { startedBy, report },
  });
  return { id: runId, tenantId, startedBy, report, createdAt: new Date(score.createdAt).toISOString() };
};

/** The tenant's eval runs, newest first. */
export const listEvalRuns = async (
  store: EvalScoreStore,
  tenantId: string,
  limit: number,
): Promise<EvalRun[]> => {
  const { scores } = await store.listScoresByScorerId({
    scorerId: SUITE_SCORER_ID,
    entityId: ENTITY.id,
    pagination: { page: 0, perPage: limit },
    filters: { organizationId: tenantId },
  });
  return scores.map((row) => {
    const metadata = (row.metadata ?? {}) as { startedBy?: string; report?: EvalReport };
    return {
      id: row.runId,
      tenantId,
      startedBy: metadata.startedBy ?? "unknown",
      report: metadata.report as EvalReport,
      createdAt: new Date(row.createdAt).toISOString(),
    };
  }).filter((run) => run.report);
};
