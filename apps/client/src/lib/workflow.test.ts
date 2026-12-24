import { describe, expect, it } from "vitest";

import { budgetState, validateWorkflow } from "@/lib/workflow";
import type { WorkflowConfig } from "@/types";

const config = (patch: Partial<WorkflowConfig> = {}): WorkflowConfig => ({
  id: "wf",
  name: "Research",
  stepPrompts: [],
  criteria: [{ id: "c1", name: "Evidence", description: "", weight: 1 }],
  passMark: 0.9,
  attemptLimit: 4,
  minSections: 3,
  maxSections: 5,
  models: [],
  tokenCeiling: 1000,
  dollarCeiling: 5,
  versions: [],
  ...patch,
});

describe("validateWorkflow", () => {
  it("accepts the plan defaults", () => {
    expect(validateWorkflow(config())).toEqual({});
  });

  it("checks the pass mark range", () => {
    expect(validateWorkflow(config({ passMark: 1.4 })).passMark).toBeDefined();
    expect(validateWorkflow(config({ passMark: -0.1 })).passMark).toBeDefined();
  });

  it("requires at least one attempt", () => {
    expect(validateWorkflow(config({ attemptLimit: 0 })).attemptLimit).toBeDefined();
  });

  it("rejects an inverted section range", () => {
    expect(validateWorkflow(config({ minSections: 6, maxSections: 5 })).sections).toBeDefined();
  });

  it("requires criterion weights", () => {
    expect(validateWorkflow(config({ criteria: [{ id: "c1", name: "Evidence", description: "", weight: 0 }] }))["weight-c1"]).toBeDefined();
  });
});

describe("budgetState", () => {
  it("flags the alert threshold and overspend", () => {
    expect(budgetState(50, 100, 0.8)).toBe("ok");
    expect(budgetState(85, 100, 0.8)).toBe("warning");
    expect(budgetState(120, 100, 0.8)).toBe("over");
    expect(budgetState(10, 0, 0.8)).toBe("ok");
  });
});
