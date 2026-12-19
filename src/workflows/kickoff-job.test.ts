import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The workflow's order, run as plain functions: the steps are mocked, and the
 * approval hook resolves with whatever decision a test gives it. The steps'
 * own work is covered in src/lib/jobs/kickoff-service.test.ts.
 */
const harness = vi.hoisted(() => ({
  calls: [] as string[],
  decision: { decision: "approve", decidedBy: "user-operator" } as { decision: string; decidedBy: string },
  hookTokens: [] as string[],
  failOn: null as string | null,
}));

vi.mock("workflow", () => ({
  createHook: ({ token }: { token: string }) => {
    harness.hookTokens.push(token);
    harness.calls.push("hook");
    return Promise.resolve(harness.decision);
  },
  FatalError: class FatalError extends Error {},
}));

vi.mock("./kickoff-job-steps", () => {
  const step = (name: string) =>
    vi.fn(async (...args: unknown[]) => {
      harness.calls.push(args.length > 2 ? `${name}:${String(args[2])}` : name);
      if (harness.failOn === name) throw new Error(`${name} broke`);
    });
  return {
    draftBriefStep: step("brief"),
    draftSowStep: step("sow"),
    markAwaitingApprovalStep: step("awaiting"),
    createTasksStep: step("tasks"),
    completeStep: step("complete"),
    markDeniedStep: step("denied"),
    markFailedStep: step("failed"),
  };
});

import { kickoffJob } from "./kickoff-job";

const input = { tenantId: "tenant-synthetic", jobId: "job-synthetic" };

beforeEach(() => {
  harness.calls = [];
  harness.hookTokens = [];
  harness.failOn = null;
  harness.decision = { decision: "approve", decidedBy: "user-operator" };
});

describe("kickoffJob", () => {
  it("drafts the brief, then the SOW, waits for approval, then creates the Tasks", async () => {
    await expect(kickoffJob(input)).resolves.toEqual({ jobId: "job-synthetic", state: "completed" });

    expect(harness.calls).toEqual(["brief", "sow", "hook", "awaiting", "tasks", "complete"]);
    expect(harness.hookTokens).toEqual(["agencyos-job-approval:job-synthetic"]);
  });

  it("stops without Tasks when the SOW is denied", async () => {
    harness.decision = { decision: "deny", decidedBy: "user-operator" };

    await expect(kickoffJob(input)).resolves.toEqual({ jobId: "job-synthetic", state: "denied" });
    expect(harness.calls).toEqual(["brief", "sow", "hook", "awaiting", "denied"]);
  });

  it.each([
    ["brief", "The Tech Lead couldn't draft the brief."],
    ["sow", "The Project Manager couldn't draft the SOW."],
    ["tasks", "The Project Manager couldn't create the Tasks."],
  ])("marks the Job failed with a plain message when the %s step fails", async (step, message) => {
    harness.failOn = step;

    await expect(kickoffJob(input)).rejects.toThrow(`${step} broke`);
    expect(harness.calls.at(-1)).toBe(`failed:${message}`);
    expect(harness.calls).not.toContain("complete");
  });
});
