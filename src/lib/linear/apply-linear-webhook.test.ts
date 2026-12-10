import { describe, expect, it } from "vitest";
import { createInMemoryTaskRepository } from "@/lib/tasks/task-repository";
import type { Task } from "@/lib/tasks/schemas";
import { applyLinearIssueUpdate } from "./apply-linear-webhook";
import { linearIssueUpdateEventSchema } from "./linear-webhook-schemas";
import { createInMemorySyncLogRepository } from "./sync-log-repository";
import {
  issueUpdatePayload,
  LINEAR_ISSUE_ID,
  LINEAR_STATES,
  LINEAR_USERS,
  type IssueUpdateOptions,
} from "./testing/linear-webhook-fixtures";

const setup = async (overrides: Partial<Task> = {}) => {
  const tasks = createInMemoryTaskRepository();
  const syncLogs = createInMemorySyncLogRepository();
  const task = await tasks.create({
    tenantId: "tenant-a",
    projectId: "project-1",
    title: "Draft homepage",
    description: "Agency scope",
    status: "todo",
    assignee: "carol@agency.test",
    linearIssueId: LINEAR_ISSUE_ID,
    ...overrides,
  });
  const apply = (options: IssueUpdateOptions) =>
    applyLinearIssueUpdate({
      event: linearIssueUpdateEventSchema.parse(issueUpdatePayload(options)),
      task,
      tasks,
      syncLogs,
    });
  return { tasks, syncLogs, task, apply };
};

describe("applyLinearIssueUpdate", () => {
  it("applies a status-only change and leaves the AgencyOS assignee untouched", async () => {
    const { tasks, syncLogs, task, apply } = await setup();

    const result = await apply({
      state: LINEAR_STATES.inProgress,
      assignee: LINEAR_USERS.bob,
      updatedFrom: { stateId: LINEAR_STATES.todo.id },
    });

    expect(result).toEqual({
      outcome: "success",
      taskId: task.id,
      patch: { status: "in_progress" },
      rejectedFields: [],
      message: "Applied Linear status to the Task.",
    });
    expect(await tasks.getByTenantAndId("tenant-a", task.id)).toMatchObject({
      status: "in_progress",
      assignee: "carol@agency.test",
      title: "Draft homepage",
    });
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([
      expect.objectContaining({
        taskId: task.id,
        linearIssueId: LINEAR_ISSUE_ID,
        direction: "inbound",
        outcome: "success",
        details: expect.objectContaining({ patch: { status: "in_progress" } }),
      }),
    ]);
  });

  it("applies status and assignee together", async () => {
    const { tasks, task, apply } = await setup();

    const result = await apply({
      state: LINEAR_STATES.done,
      assignee: LINEAR_USERS.bob,
      updatedFrom: { stateId: LINEAR_STATES.inProgress.id, assigneeId: LINEAR_USERS.alice.id },
    });

    expect(result.message).toBe("Applied Linear status and assignee to the Task.");
    expect(await tasks.getByTenantAndId("tenant-a", task.id)).toMatchObject({
      status: "done",
      assignee: "bob@agency.test",
    });
  });

  it("rejects title and description edits, logs them, and still applies the status", async () => {
    const { tasks, syncLogs, task, apply } = await setup();

    const result = await apply({
      title: "Hijacked",
      description: "Not owned",
      state: LINEAR_STATES.done,
      updatedFrom: {
        title: "Draft homepage",
        description: "Agency scope",
        stateId: LINEAR_STATES.todo.id,
      },
    });

    expect(result).toMatchObject({
      outcome: "rejected-field",
      rejectedFields: ["title", "description"],
      message:
        "Rejected Linear edits to AgencyOS-owned title and description. Applied Linear status to the Task.",
    });
    expect(await tasks.getByTenantAndId("tenant-a", task.id)).toMatchObject({
      status: "done",
      title: "Draft homepage",
      description: "Agency scope",
    });
    const [log] = await syncLogs.listByTenant("tenant-a");
    expect(log).toMatchObject({
      outcome: "rejected-field",
      rejectedFields: ["title", "description"],
      details: { attemptedTitle: "Hijacked", attemptedDescription: "Not owned" },
    });
  });

  it("logs a status with no AgencyOS equivalent as a conflict and changes nothing", async () => {
    const { tasks, syncLogs, task, apply } = await setup();

    const result = await apply({
      state: LINEAR_STATES.canceled,
      updatedFrom: { stateId: LINEAR_STATES.todo.id },
    });

    expect(result).toMatchObject({ outcome: "conflict", patch: {} });
    expect(await tasks.getByTenantAndId("tenant-a", task.id)).toEqual(task);
    const [log] = await syncLogs.listByTenant("tenant-a");
    expect(log).toMatchObject({
      outcome: "conflict",
      message:
        'Linear status "Canceled" has no AgencyOS equivalent, so the Task status was left as it is.',
      details: { linearStateType: "canceled" },
    });
  });

  it("writes nothing when the Task already matches Linear", async () => {
    const { tasks, syncLogs, task, apply } = await setup({ status: "in_progress" });

    const result = await apply({
      state: LINEAR_STATES.inProgress,
      updatedFrom: { stateId: LINEAR_STATES.todo.id },
    });

    expect(result).toMatchObject({ outcome: "unchanged", patch: {} });
    expect(await tasks.getByTenantAndId("tenant-a", task.id)).toEqual(task);
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([]);
  });

  it("reports a conflict when the Task disappeared before the update", async () => {
    const { tasks, syncLogs, task } = await setup();
    const missing = { ...task, id: "deleted-task" };

    const result = await applyLinearIssueUpdate({
      event: linearIssueUpdateEventSchema.parse(issueUpdatePayload()),
      task: missing,
      tasks,
      syncLogs,
    });

    expect(result).toMatchObject({ outcome: "conflict", patch: {} });
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([
      expect.objectContaining({ outcome: "conflict", taskId: "deleted-task" }),
    ]);
  });
});
