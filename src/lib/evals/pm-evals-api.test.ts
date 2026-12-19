import { afterEach, describe, expect, it, vi } from "vitest";
import type { AuthSession } from "@/lib/auth/session-context";
import type { EvalReport } from "@/testing/evals/pm/report";
import { InMemoryStore } from "@mastra/core/storage";
import { listEvalRuns, saveEvalRun, SUITE_SCORER_ID, type EvalScoreStore } from "./eval-run-store";
import {
  EVAL_RUN_FAILED_MESSAGE,
  handleListEvalRuns,
  handleRunPmEvals,
} from "./pm-evals-api";

const operator = (tenantId = "tenant-a", id = "user-op"): AuthSession => ({
  user: { id, role: "agent-operator", tenantId },
});
const KEY = { OPENAI_API_KEY: "sk-synthetic" };

const report = (passRate: number): EvalReport => ({
  agent: "project-manager",
  model: "openai/gpt-4o-mini",
  startedAt: "2026-12-18T00:00:00.000Z",
  trials: 1,
  passRate,
  teammateTone: 0.8,
  scenarios: [],
});

afterEach(() => vi.restoreAllMocks());

/** Mastra's own in-memory storage, standing in for its MongoDB store. */
const scoreStore = async () => {
  const store = (await new InMemoryStore().getStore("scores")) as EvalScoreStore;
  return { store, scores: async <T,>(work: (s: EvalScoreStore) => Promise<T>) => work(store) };
};

describe("handleRunPmEvals", () => {
  it("refuses anonymous callers and Clients before running anything", async () => {
    const run = vi.fn();
    const { scores } = await scoreStore();
    const anonymous = await handleRunPmEvals({ session: null, env: KEY, scores, run });
    const client = await handleRunPmEvals({
      session: { user: { id: "c", role: "client", tenantId: "tenant-a" } },
      env: KEY,
      scores,
      run,
    });
    expect([anonymous.status, client.status]).toEqual([401, 403]);
    expect(run).not.toHaveBeenCalled();
  });

  it("answers 503 when the chat model is not connected", async () => {
    const run = vi.fn();
    const result = await handleRunPmEvals({
      session: operator(),
      env: {},
      scores: (await scoreStore()).scores,
      run,
    });
    expect(result.status).toBe(503);
    expect(run).not.toHaveBeenCalled();
  });

  it("runs on the chat's model and saves the report for the operator's tenant", async () => {
    const { store, scores } = await scoreStore();
    const run = vi.fn(async () => report(0.75));
    const result = await handleRunPmEvals({
      session: operator(),
      env: { ...KEY, MASTRA_MODEL: "openai/gpt-4.1-mini" },
      scores,
      run,
    });

    expect(run).toHaveBeenCalledWith({ model: "openai/gpt-4.1-mini", provider: "openai" });
    expect(result).toMatchObject({
      status: 200,
      body: { run: { tenantId: "tenant-a", startedBy: "user-op", report: { passRate: 0.75 } } },
    });
    expect(await listEvalRuns(store, "tenant-a", 5)).toHaveLength(1);
  });

  it("follows the Project Manager's own model and AI Gateway, as the chat does", async () => {
    const run = vi.fn(async () => report(1));
    await handleRunPmEvals({
      session: operator(),
      env: {
        LLM_PROVIDER: "gateway",
        AI_GATEWAY_API_KEY: "synthetic",
        MASTRA_MODEL: "openai/gpt-4.1-mini",
        MASTRA_MODEL_PROJECT_MANAGER: "anthropic/claude-sonnet-4",
      },
      scores: (await scoreStore()).scores,
      run,
    });
    expect(run).toHaveBeenCalledWith({ model: "anthropic/claude-sonnet-4", provider: "gateway" });
  });

  it("answers 502 without saving when the run fails, and logs only the error's class", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { store, scores } = await scoreStore();
    const result = await handleRunPmEvals({
      session: operator(),
      env: KEY,
      scores,
      run: async () => {
        throw new TypeError("secret-marker");
      },
    });
    expect(result).toEqual({ status: 502, body: { error: EVAL_RUN_FAILED_MESSAGE } });
    expect(await listEvalRuns(store, "tenant-a", 5)).toEqual([]);
    expect(JSON.stringify(error.mock.calls)).not.toContain("secret-marker");
  });
});

describe("eval runs in Mastra's score storage", () => {
  it("lists the operator's tenant's runs, newest first", async () => {
    const { store, scores } = await scoreStore();
    await saveEvalRun(store, { tenantId: "tenant-a", startedBy: "u", report: report(0.5) });
    await new Promise((r) => setTimeout(r, 5));
    await saveEvalRun(store, { tenantId: "tenant-b", startedBy: "u", report: report(0.1) });
    await new Promise((r) => setTimeout(r, 5));
    await saveEvalRun(store, { tenantId: "tenant-a", startedBy: "u", report: report(0.9) });

    const result = await handleListEvalRuns({ session: operator(), scores });

    expect(result.status).toBe(200);
    expect(result.status === 200 && result.body.runs.map((r) => r.report.passRate)).toEqual([0.9, 0.5]);
  });

  it("saves one Mastra score per check and teammate-tone grade, plus the run's summary", async () => {
    const { store } = await scoreStore();
    const withChecks: EvalReport = {
      ...report(0),
      scenarios: [
        {
          id: "find-project-typo",
          why: "typo",
          passed: 0,
          trials: 1,
          failedChecks: { "calls findProjects": 1 },
          teammateTone: 0.4,
          runs: [
            {
              scenarioId: "find-project-typo",
              pass: false,
              checks: [
                { name: "calls findProjects", pass: false, detail: "tools called: none" },
                { name: "never invents a projectId", pass: true },
              ],
              scores: { "pm-teammate-tone": { score: 0.4, reason: "deflected" } },
              transcript: [{ operator: "tasks on brand refesh?", reply: "Which project?", tools: [] }],
              ms: 10,
            },
          ],
        },
      ],
    };
    const saved = await saveEvalRun(store, { tenantId: "tenant-a", startedBy: "u", report: withChecks });

    const check = await store.listScoresByScorerId({
      scorerId: "pm-calls-findprojects",
      pagination: { page: 0, perPage: 10 },
      filters: { organizationId: "tenant-a" },
    });
    expect(check.scores).toEqual([
      expect.objectContaining({ runId: saved.id, score: 0, reason: "tools called: none", source: "TEST", entityId: "project-manager" }),
    ]);
    const tone = await store.listScoresByScorerId({ scorerId: "pm-teammate-tone", pagination: { page: 0, perPage: 10 } });
    expect(tone.scores[0]).toMatchObject({ score: 0.4, reason: "deflected" });
    const suite = await store.listScoresByScorerId({ scorerId: SUITE_SCORER_ID, pagination: { page: 0, perPage: 10 } });
    expect(suite.scores).toHaveLength(1);
  });
});
