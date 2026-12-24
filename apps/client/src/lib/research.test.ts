import { describe, expect, it } from "vitest";

import { advanceRun, bestAttempt, filterResearchRuns, RUN_STEPS, runStatusLabel } from "@/lib/research";
import { runs } from "@/data/sample-data";

describe("research runs", () => {
  it("labels each status", () => {
    expect(runStatusLabel(runs[0])).toBe("Waiting for answers");
    expect(runStatusLabel(runs[1])).toBe(`Running: ${RUN_STEPS[3]}`);
    expect(runStatusLabel(runs[3])).toBe("Stopped after 4 attempts");
  });

  it("advances parallel sections without changing finished runs", () => {
    const running = advanceRun(runs[1]);
    expect(running.sections.some((s) => s.status === "Researching")).toBe(true);
    expect(running.sections.filter((s) => s.status === "Done").length).toBeGreaterThan(1);
    expect(advanceRun(runs[2])).toEqual(runs[2]);
  });

  it("finds the best scoring attempt", () => {
    expect(bestAttempt(runs[2]).score).toBe(0.94);
  });

  it("pins waiting runs and keeps failed runs out of the Stopped filter", () => {
    const waiting = { ...runs[1], id: "waiting-later", status: "waiting" as const };
    const failed = { ...runs[3], id: "failed-run", status: "failed" as const };
    const all = filterResearchRuns([runs[1], waiting, runs[2], runs[3], failed], "All");

    expect(all.map((run) => run.id)).toEqual([waiting.id, runs[1].id, runs[2].id, runs[3].id, failed.id]);
    expect(filterResearchRuns(all, "Active").map((run) => run.id)).toEqual([waiting.id, runs[1].id]);
    expect(filterResearchRuns(all, "Passed").map((run) => run.id)).toEqual([runs[2].id]);
    expect(filterResearchRuns(all, "Stopped").map((run) => run.id)).toEqual([runs[3].id]);
  });
});
