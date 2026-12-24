import { describe, expect, it } from "vitest";

import {
  filterResearchRuns,
  normalizeResearchRun,
  normalizeResearchRuns,
  type ResearchRunListItem,
  type ResearchRunRecord,
} from "./research-runs";

const run = (snapshot: unknown, createdAt = "2026-12-19T15:00:00Z"): ResearchRunRecord => ({
  runId: "run-1",
  createdAt,
  snapshot,
});

describe("normalizeResearchRun", () => {
  it("reads serialized snapshots and pins the prompt from workflow input", () => {
    const item = normalizeResearchRun(run(JSON.stringify({
      status: "suspended",
      context: { input: { prompt: "  Compare\n  design systems  " } },
      suspendedPaths: { enhance: [0] },
    })));

    expect(item).toMatchObject({
      prompt: "Compare design systems",
      kind: "waiting",
      attempt: 1,
      maxAttempts: 4,
    });
  });

  it("distinguishes editing the brief from waiting for answers", () => {
    const item = normalizeResearchRun(run({ status: "suspended", suspendedPaths: { brief: [1] } }));
    expect(item.kind).toBe("editing");
  });

  it("shows the friendly current step for an active run", () => {
    const item = normalizeResearchRun(run({ status: "running", activeStepsPath: { "section-research": [3] } }));
    expect(item).toMatchObject({ kind: "running", currentStep: "Research" });
  });

  it("maps a passed result with its attempt and rubric score", () => {
    const item = normalizeResearchRun(run({
      status: "success",
      result: { outcome: "passed", attempt: 2, score: 0.94 },
    }));

    expect(item).toMatchObject({ kind: "passed", attempt: 2, score: 0.94 });
  });

  it("maps a stopped result with its best score and attempt limit", () => {
    const item = normalizeResearchRun(run({
      status: "success",
      result: { status: "stopped", attemptCount: 4, attemptLimit: 4, bestScore: 0.82 },
    }));

    expect(item).toMatchObject({ kind: "stopped", attempt: 4, maxAttempts: 4, bestScore: 0.82 });
  });

  it("maps failed workflow states", () => {
    expect(normalizeResearchRun(run({ status: "failed" })).kind).toBe("failed");
    expect(normalizeResearchRun(run({ status: "tripwire" })).kind).toBe("failed");
  });

  it("handles malformed snapshots without dropping the row", () => {
    const item = normalizeResearchRun(run("not json"));
    expect(item).toMatchObject({ runId: "run-1", prompt: "Research run", kind: "running" });
  });
});

describe("normalizeResearchRuns", () => {
  it("puts runs waiting for answers first, then sorts newest first", () => {
    const items = normalizeResearchRuns([
      run({ status: "success", result: { outcome: "passed" } }, "2026-12-18T15:00:00Z"),
      { ...run({ status: "suspended", suspendedPaths: { enhance: [0] } }, "2026-12-17T15:00:00Z"), runId: "waiting" },
      run({ status: "running" }, "2026-12-19T15:00:00Z"),
    ]);

    expect(items.map((item) => item.runId)).toEqual(["waiting", "run-1", "run-1"]);
    expect(items[1].createdAt).toBe("2026-12-19T15:00:00Z");
  });
});

describe("filterResearchRuns", () => {
  const items = ["waiting", "editing", "running", "passed", "stopped", "failed"].map((kind) => ({
    runId: kind,
    kind,
  })) as ResearchRunListItem[];

  it("filters active and terminal states", () => {
    expect(filterResearchRuns(items, "active").map((item) => item.kind)).toEqual(["waiting", "editing", "running"]);
    expect(filterResearchRuns(items, "passed").map((item) => item.kind)).toEqual(["passed"]);
    expect(filterResearchRuns(items, "stopped").map((item) => item.kind)).toEqual(["stopped"]);
    expect(filterResearchRuns(items, "all")).toHaveLength(6);
  });
});
