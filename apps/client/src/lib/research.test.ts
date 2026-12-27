import { describe, expect, it } from "vitest";

import { bestAttempt, RUN_STEPS, runStatusLabel } from "@/lib/research";
import type { ResearchRun } from "@/types";

const run = (patch: Partial<ResearchRun>): ResearchRun => ({
  id: "run",
  prompt: "Research onboarding patterns",
  startedAt: "2026-12-22",
  status: "running",
  step: 3,
  attempt: 2,
  enhancedBrief: "",
  questions: [],
  answers: {},
  sections: [
    { id: "s1", goal: "Kickoff", expectedOutput: "Summary", status: "Researching", findings: "", sources: [] },
    { id: "s2", goal: "Assets", expectedOutput: "Checklist", status: "Queued", findings: "", sources: [] },
  ],
  attempts: [
    { number: 1, score: 0.81, reasons: [], redoneSections: [] },
    { number: 2, score: 0.94, reasons: [], redoneSections: [] },
  ],
  report: "",
  savedVersion: null,
  tokensUsed: 0,
  dollarsUsed: 0,
  tokenCeiling: 1000,
  dollarCeiling: 10,
  pins: [],
  ...patch,
});

describe("research runs", () => {
  it("labels each status", () => {
    expect(runStatusLabel(run({ status: "waiting" }))).toBe("Waiting for answers");
    expect(runStatusLabel(run({ status: "running" }))).toBe(`Running: ${RUN_STEPS[3]}`);
    expect(runStatusLabel(run({ status: "stopped" }))).toBe("Stopped after 4 attempts");
  });

  it("finds the best scoring attempt", () => {
    expect(bestAttempt(run({})).score).toBe(0.94);
  });
});
