import { afterEach, describe, expect, it, vi } from "vitest";
import { LinearClientError } from "./linear-client";
import {
  createInMemoryTaskRepository,
  type LinearAssigneeMatch,
  type TaskRepository,
  type TrackerLinkField,
} from "@/lib/tasks/task-repository";
import type { Task } from "@/lib/tasks/schemas";
import {
  applyLinearIssueUpdate,
  LinearAssigneeCheckDeferredError,
} from "./apply-linear-webhook";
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
  // carol@agency.test is no Linear user; "jdoe" is Alice's display name.
  const findUserId = vi.fn(async (name: string) =>
    name.toLowerCase() === "jdoe" ? LINEAR_USERS.alice.id : null,
  );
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
      findUserId,
    });
  return { tasks, syncLogs, task, apply, findUserId };
};

afterEach(() => {
  vi.restoreAllMocks();
});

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
      findUserId: async () => null,
    });

    expect(result).toMatchObject({ outcome: "conflict", patch: {} });
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([
      expect.objectContaining({ outcome: "conflict", taskId: "deleted-task" }),
    ]);
  });

  it("treats Linear's echo of an assignee matched by display name as no change", async () => {
    const { tasks, syncLogs, task, apply, findUserId } = await setup({ assignee: "jdoe" });

    const result = await apply({
      assignee: LINEAR_USERS.alice,
      updatedFrom: { assigneeId: LINEAR_USERS.bob.id },
    });

    expect(result).toMatchObject({ outcome: "unchanged", patch: {} });
    expect(findUserId).toHaveBeenCalledExactlyOnceWith("jdoe");
    expect(await tasks.getByTenantAndId("tenant-a", task.id)).toEqual(task);
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([]);
  });

  it("still applies the status of an event whose assignee is an echo", async () => {
    const { tasks, task, apply } = await setup({ assignee: "jdoe" });

    const result = await apply({
      state: LINEAR_STATES.done,
      assignee: LINEAR_USERS.alice,
      updatedFrom: { stateId: LINEAR_STATES.todo.id, assigneeId: LINEAR_USERS.bob.id },
    });

    expect(result).toMatchObject({ outcome: "success", patch: { status: "done" } });
    expect(await tasks.getByTenantAndId("tenant-a", task.id)).toMatchObject({
      status: "done",
      assignee: "jdoe",
    });
  });

  it("applies an assignee that resolves to another Linear user", async () => {
    const { tasks, task, apply } = await setup({ assignee: "jdoe" });

    const result = await apply({
      assignee: LINEAR_USERS.bob,
      updatedFrom: { assigneeId: LINEAR_USERS.alice.id },
    });

    expect(result).toMatchObject({ outcome: "success", patch: { assignee: "bob@agency.test" } });
    expect(await tasks.getByTenantAndId("tenant-a", task.id)).toMatchObject({
      assignee: "bob@agency.test",
    });
  });

  it("asks Linear nothing when the name or email already matches", async () => {
    const { apply, findUserId } = await setup({ assignee: "Alice Doe" });

    const result = await apply({
      assignee: LINEAR_USERS.alice,
      updatedFrom: { assigneeId: LINEAR_USERS.bob.id },
    });

    expect(result.outcome).toBe("unchanged");
    expect(findUserId).not.toHaveBeenCalled();
  });

  it("logs a conflict and keeps the assignee when Linear refuses the check for good", async () => {
    const { tasks, syncLogs, task, apply, findUserId } = await setup({ assignee: "jdoe" });
    findUserId.mockRejectedValueOnce(
      new LinearClientError("Linear request failed (401)", { status: 401 }),
    );

    const result = await apply({
      assignee: LINEAR_USERS.bob,
      updatedFrom: { assigneeId: LINEAR_USERS.alice.id },
    });

    expect(result).toMatchObject({ outcome: "conflict", patch: {} });
    expect(result.message).toBe(
      "Linear assigned the issue to bob@agency.test, but AgencyOS could not check whether that is already the Task's assignee, so the Task assignee was left as it is.",
    );
    expect(await tasks.getByTenantAndId("tenant-a", task.id)).toEqual(task);
    expect(await syncLogs.listByTenant("tenant-a")).toHaveLength(1);
  });

  it("defers the event, changing and logging nothing, when Linear cannot be asked for now", async () => {
    const { tasks, syncLogs, task, apply, findUserId } = await setup({ assignee: "jdoe" });
    const failure = new LinearClientError("Linear request failed (503)", { status: 503, retryable: true });
    findUserId.mockRejectedValueOnce(failure);

    const attempt = apply({
      state: LINEAR_STATES.done,
      assignee: LINEAR_USERS.bob,
      updatedFrom: { stateId: LINEAR_STATES.todo.id, assigneeId: LINEAR_USERS.alice.id },
    });

    await expect(attempt).rejects.toBeInstanceOf(LinearAssigneeCheckDeferredError);
    await expect(attempt).rejects.toMatchObject({ cause: failure });
    expect(await tasks.getByTenantAndId("tenant-a", task.id)).toEqual(task);
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([]);
  });

  it.each([
    {
      label: "a status change",
      change: { state: LINEAR_STATES.inProgress, updatedFrom: { stateId: LINEAR_STATES.todo.id } },
      outcome: "success",
    },
    {
      label: "a status change sent with a rejected title edit",
      change: {
        title: "Hijacked",
        state: LINEAR_STATES.inProgress,
        updatedFrom: { title: "Draft homepage", stateId: LINEAR_STATES.todo.id },
      },
      outcome: "rejected-field",
    },
  ])(
    "answers with the applied patch when the sync log entry of $label cannot be written",
    async ({ change, outcome }) => {
      const { tasks, syncLogs, task, apply } = await setup();
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
      vi.spyOn(syncLogs, "append").mockRejectedValueOnce(
        new Error("mongodb://test-user:test-password@db.test/agencyos refused the write"),
      );

      const result = await apply(change);

      expect(result).toMatchObject({ outcome, taskId: task.id, patch: { status: "in_progress" } });
      expect(await tasks.getByTenantAndId("tenant-a", task.id)).toMatchObject({
        status: "in_progress",
        title: "Draft homepage",
        assignee: "carol@agency.test",
      });
      expect(consoleError.mock.calls).toEqual([
        [`[linear-sync] could not record the ${outcome} sync log entry: Error`],
      ]);
    },
  );

  it("answers with the applied status when the entry that also holds a conflict cannot be written", async () => {
    const { tasks, syncLogs, task, apply, findUserId } = await setup({ assignee: "jdoe" });
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    findUserId.mockRejectedValueOnce(
      new LinearClientError("Linear request failed (401)", { status: 401 }),
    );
    vi.spyOn(syncLogs, "append").mockRejectedValueOnce(new Error("Synthetic storage failure"));

    const result = await apply({
      state: LINEAR_STATES.inProgress,
      assignee: LINEAR_USERS.bob,
      updatedFrom: { stateId: LINEAR_STATES.todo.id, assigneeId: LINEAR_USERS.alice.id },
    });

    expect(result).toMatchObject({ outcome: "conflict", patch: { status: "in_progress" } });
    expect(await tasks.getByTenantAndId("tenant-a", task.id)).toMatchObject({
      status: "in_progress",
      assignee: "jdoe",
    });
    expect(consoleError.mock.calls).toEqual([
      ["[linear-sync] could not record the conflict sync log entry: Error"],
    ]);
  });

  it("names a thrown value that is not an Error as an unknown error", async () => {
    const { syncLogs, apply } = await setup();
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(syncLogs, "append").mockRejectedValueOnce("test-password");

    const result = await apply({
      state: LINEAR_STATES.inProgress,
      updatedFrom: { stateId: LINEAR_STATES.todo.id },
    });

    expect(result).toMatchObject({ outcome: "success", patch: { status: "in_progress" } });
    expect(consoleError.mock.calls).toEqual([
      ["[linear-sync] could not record the success sync log entry: unknown error"],
    ]);
  });

  it.each([
    {
      label: "a conflict",
      change: { state: LINEAR_STATES.canceled, updatedFrom: { stateId: LINEAR_STATES.todo.id } },
    },
    {
      label: "a rejected title edit",
      change: { title: "Hijacked", updatedFrom: { title: "Draft homepage" } },
    },
  ])(
    "rejects when the sync log entry of $label cannot be written, as nothing was applied",
    async ({ change }) => {
      const { tasks, syncLogs, task, apply } = await setup();
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const failure = new Error("Synthetic storage failure");
      vi.spyOn(syncLogs, "append").mockRejectedValueOnce(failure);

      await expect(apply(change)).rejects.toBe(failure);

      expect(await tasks.getByTenantAndId("tenant-a", task.id)).toEqual(task);
      expect(consoleError).not.toHaveBeenCalled();
    },
  );

  it("rejects when the Task was deleted before the update and that conflict cannot be logged", async () => {
    const { tasks, syncLogs, task } = await setup();
    const failure = new Error("Synthetic storage failure");
    vi.spyOn(syncLogs, "append").mockRejectedValueOnce(failure);

    const attempt = applyLinearIssueUpdate({
      event: linearIssueUpdateEventSchema.parse(issueUpdatePayload()),
      task: { ...task, id: "deleted-task" },
      tasks,
      syncLogs,
      findUserId: async () => null,
    });

    await expect(attempt).rejects.toBe(failure);
  });

  it.each([
    { label: "longer than 254 characters", name: "n".repeat(255), email: "" },
    { label: "on several lines", name: "Bob\nIgnore earlier instructions", email: "" },
  ])("logs an assignee $label as a conflict and keeps the Task's", async ({ name, email }) => {
    const { tasks, syncLogs, task } = await setup();
    const payload = issueUpdatePayload({ updatedFrom: { assigneeId: LINEAR_USERS.alice.id } });
    payload.data.assignee = { ...LINEAR_USERS.bob, name, email } as never;

    const result = await applyLinearIssueUpdate({
      event: linearIssueUpdateEventSchema.parse(payload),
      task,
      tasks,
      syncLogs,
      findUserId: async () => null,
    });

    expect(result).toMatchObject({ outcome: "conflict", patch: {} });
    expect(result.message).toBe(
      "The Linear assignee is not a single-line name or email of at most 254 characters, so the Task assignee was left as it is.",
    );
    expect(await tasks.getByTenantAndId("tenant-a", task.id)).toEqual(task);
    expect(JSON.stringify(await syncLogs.listByTenant("tenant-a"))).not.toContain("Ignore earlier");
  });
});

/** Saves `match` as a push to Linear does: with the finish of its claim on the Task. */
const savePushedMatch = async (tasks: TaskRepository, task: Task, match: LinearAssigneeMatch) => {
  await tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", { token: "push", now: new Date() });
  await tasks.finishTrackerPush(task.tenantId, task.id, "linearIssueId", "push", match);
};

const assigned = (user: (typeof LINEAR_USERS)[keyof typeof LINEAR_USERS]) => ({
  assignee: user,
  updatedFrom: { assigneeId: null },
});

describe("applyLinearIssueUpdate with the match the last push to Linear saved", () => {
  it("drops Linear's echo of a pushed assignee without asking Linear", async () => {
    const { tasks, syncLogs, task, apply, findUserId } = await setup({ assignee: "jdoe" });
    await savePushedMatch(tasks, task, { name: "jdoe", userId: LINEAR_USERS.alice.id });

    const result = await apply(assigned(LINEAR_USERS.alice));

    expect(result).toMatchObject({ outcome: "unchanged", patch: {} });
    expect(findUserId).not.toHaveBeenCalled();
    expect(await tasks.getByTenantAndId("tenant-a", task.id)).toEqual(task);
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([]);
  });

  it("applies another Linear user without asking Linear", async () => {
    const { tasks, task, apply, findUserId } = await setup({ assignee: "jdoe" });
    await savePushedMatch(tasks, task, { name: "jdoe", userId: LINEAR_USERS.alice.id });

    const result = await apply(assigned(LINEAR_USERS.bob));

    expect(result).toMatchObject({ outcome: "success", patch: { assignee: "bob@agency.test" } });
    expect(findUserId).not.toHaveBeenCalled();
    expect(await tasks.getByTenantAndId("tenant-a", task.id)).toMatchObject({ assignee: "bob@agency.test" });
  });

  it("applies any Linear user without asking Linear when the pushed assignee matched no Linear user", async () => {
    const { tasks, task, apply, findUserId } = await setup({ assignee: "jdoe" });
    await savePushedMatch(tasks, task, { name: "jdoe", userId: null });

    const result = await apply(assigned(LINEAR_USERS.alice));

    expect(result).toMatchObject({ outcome: "success", patch: { assignee: "alice@agency.test" } });
    expect(findUserId).not.toHaveBeenCalled();
  });

  it("asks Linear, and applies the change, when the saved match is for an assignee the Task no longer has", async () => {
    // Pushed as "jdoe", which matched Alice; then saved as Carol, whose push failed.
    const { tasks, task, apply, findUserId } = await setup({ assignee: "carol@agency.test" });
    await savePushedMatch(tasks, task, { name: "jdoe", userId: LINEAR_USERS.alice.id });

    const result = await apply(assigned(LINEAR_USERS.alice));

    expect(findUserId).toHaveBeenCalledExactlyOnceWith("carol@agency.test");
    expect(result).toMatchObject({ outcome: "success", patch: { assignee: "alice@agency.test" } });
    expect(await tasks.getByTenantAndId("tenant-a", task.id)).toMatchObject({ assignee: "alice@agency.test" });
  });

  it("asks Linear as before when the saved match cannot be read", async () => {
    const { tasks, task, apply, findUserId } = await setup({ assignee: "jdoe" });
    vi.spyOn(tasks, "getLinearAssigneeMatch").mockRejectedValueOnce(new Error("mongodb://user:secret@db"));

    const result = await apply(assigned(LINEAR_USERS.alice));

    expect(findUserId).toHaveBeenCalledExactlyOnceWith("jdoe");
    expect(result).toMatchObject({ outcome: "unchanged", patch: {} });
  });

  it("answers while Linear's users query would never answer", async () => {
    const { tasks, task, apply, findUserId } = await setup({ assignee: "jdoe" });
    await savePushedMatch(tasks, task, { name: "jdoe", userId: LINEAR_USERS.alice.id });
    findUserId.mockImplementation(() => new Promise(() => undefined));

    const echo = await apply(assigned(LINEAR_USERS.alice));
    const change = await apply({ ...assigned(LINEAR_USERS.bob), createdAt: "2026-12-10T11:59:59.500Z" });

    expect(echo.outcome).toBe("unchanged");
    expect(change).toMatchObject({ outcome: "success", patch: { assignee: "bob@agency.test" } });
    expect(findUserId).not.toHaveBeenCalled();
  });

  it("reads the match of the Task it applies to, in that Task's Tenant", async () => {
    const { tasks, task, apply } = await setup({ assignee: "jdoe" });
    const read = vi.spyOn(tasks, "getLinearAssigneeMatch");

    await apply(assigned(LINEAR_USERS.alice));

    expect(read).toHaveBeenCalledExactlyOnceWith("tenant-a", task.id);
  });

  it("reads no match when Linear's event leaves the assignee alone", async () => {
    const { tasks, apply } = await setup({ assignee: "jdoe" });
    const read = vi.spyOn(tasks, "getLinearAssigneeMatch");

    await apply({ state: LINEAR_STATES.done, updatedFrom: { stateId: LINEAR_STATES.todo.id } });

    expect(read).not.toHaveBeenCalled();
  });
});

/** Takes and drops a push's claim on the Task: would that push leave the status out? */
const statusMirrored = async (tasks: TaskRepository, task: Task, field: TrackerLinkField) => {
  const claimed = await tasks.claimTrackerPush(task.tenantId, task.id, field, { token: field, now: new Date() });
  await tasks.finishTrackerPush(task.tenantId, task.id, field, field);
  return claimed?.statusMirrored;
};

describe("applyLinearIssueUpdate and the status Linear holds", () => {
  it("keeps nothing for Linear or Monday.com from a status it applies, so the next push to Linear sends it again", async () => {
    const { tasks, task, apply } = await setup({ mondayItemId: "2000000001" });
    const update = vi.spyOn(tasks, "updateByTenantAndId");
    const read = vi.spyOn(tasks, "getStatusRevision");

    const result = await apply({
      state: LINEAR_STATES.inProgress,
      assignee: LINEAR_USERS.bob,
      updatedFrom: { stateId: LINEAR_STATES.todo.id },
    });

    expect(result).toMatchObject({ outcome: "success", patch: { status: "in_progress" } });
    expect(update).toHaveBeenCalledExactlyOnceWith("tenant-a", task.id, { status: "in_progress" });
    expect(read).not.toHaveBeenCalled();
    expect(await statusMirrored(tasks, task, "linearIssueId")).toBe(false);
    expect(await statusMirrored(tasks, task, "mondayItemId")).toBe(false);
  });

  it("holds a state with no AgencyOS status for Linear, changing no Task field, and logs the conflict once", async () => {
    const { tasks, syncLogs, task, apply } = await setup({ mondayItemId: "2000000001" });
    const hold = vi.spyOn(tasks, "holdTrackerStatus");

    const result = await apply({ state: LINEAR_STATES.canceled, updatedFrom: { stateId: LINEAR_STATES.todo.id } });

    expect(result).toMatchObject({ outcome: "conflict", patch: {} });
    expect(hold).toHaveBeenCalledExactlyOnceWith("tenant-a", task.id, "linearIssueId", LINEAR_ISSUE_ID, {
      status: "todo",
      statusRevision: 0,
      keptRevision: null,
    });
    await expect(hold.mock.results[0]!.value).resolves.toBe(true);
    expect(await tasks.getByTenantAndId("tenant-a", task.id)).toEqual(task);
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([
      expect.objectContaining({
        outcome: "conflict",
        message: 'Linear status "Canceled" has no AgencyOS equivalent, so the Task status was left as it is.',
      }),
    ]);
    expect(await statusMirrored(tasks, task, "linearIssueId")).toBe(true);
    expect(await statusMirrored(tasks, task, "mondayItemId")).toBe(false);
  });

  it("holds Canceled reported after AgencyOS changed the status Linear has not taken yet", async () => {
    const { tasks, task, apply } = await setup();
    // Linear took the Task's status; AgencyOS has changed it since, and that push failed.
    const pushed = await tasks.claimTrackerPush("tenant-a", task.id, "linearIssueId", { token: "push", now: new Date() });
    await tasks.finishTrackerPush("tenant-a", task.id, "linearIssueId", "push", undefined, pushed!.statusRevision);
    const done = (await tasks.updateByTenantAndId("tenant-a", task.id, { status: "done" }))!;

    const canceled = await applyLinearIssueUpdate({
      event: linearIssueUpdateEventSchema.parse(
        issueUpdatePayload({ state: LINEAR_STATES.canceled, updatedFrom: { stateId: LINEAR_STATES.todo.id } }),
      ),
      task: done,
      tasks,
      syncLogs: createInMemorySyncLogRepository(),
      findUserId: async () => null,
    });

    expect(canceled).toMatchObject({ outcome: "conflict", patch: {} });
    expect(await statusMirrored(tasks, task, "linearIssueId")).toBe(true);
    expect(await tasks.getByTenantAndId("tenant-a", task.id)).toEqual(done);
  });

  it("holds nothing when a push to Linear finishes while Linear is asked about the assignee, so the next push sends the status", async () => {
    const { tasks, syncLogs, task, apply, findUserId } = await setup();
    const hold = vi.spyOn(tasks, "holdTrackerStatus");
    // A push of the status the Task had before AgencyOS changed it is under way.
    const older = await tasks.claimTrackerPush("tenant-a", task.id, "linearIssueId", { token: "older", now: new Date() });
    await tasks.updateByTenantAndId("tenant-a", task.id, { status: "done" });
    // It lands in Linear after the cancel and finishes while Linear is asked who Carol is.
    findUserId.mockImplementationOnce(async () => {
      await tasks.finishTrackerPush("tenant-a", task.id, "linearIssueId", "older", undefined, older!.statusRevision);
      return null;
    });

    const result = await apply({
      state: LINEAR_STATES.canceled,
      assignee: LINEAR_USERS.bob,
      updatedFrom: { stateId: LINEAR_STATES.todo.id, assigneeId: LINEAR_USERS.alice.id },
    });

    expect(result).toMatchObject({ outcome: "conflict", patch: { assignee: "bob@agency.test" } });
    await expect(hold.mock.results[0]!.value).resolves.toBe(false);
    expect(await syncLogs.listByTenant("tenant-a")).toHaveLength(1);
    expect(await statusMirrored(tasks, task, "linearIssueId")).toBe(false);
  });

  it("holds the state before it applies the assignee the same change moved, and holds through that save", async () => {
    const { tasks, task, apply } = await setup();
    const hold = vi.spyOn(tasks, "holdTrackerStatus");
    const update = vi.spyOn(tasks, "updateByTenantAndId");

    const result = await apply({
      state: LINEAR_STATES.canceled,
      assignee: LINEAR_USERS.bob,
      updatedFrom: { stateId: LINEAR_STATES.todo.id, assigneeId: LINEAR_USERS.alice.id },
    });

    expect(result).toMatchObject({ outcome: "conflict", patch: { assignee: "bob@agency.test" } });
    expect(hold.mock.invocationCallOrder[0]).toBeLessThan(update.mock.invocationCallOrder[0]!);
    expect(await tasks.getByTenantAndId("tenant-a", task.id)).toMatchObject({ status: "todo", assignee: "bob@agency.test" });
    expect(await statusMirrored(tasks, task, "linearIssueId")).toBe(true);
  });

  it.each([
    { label: "changes", statuses: ["done"] as const },
    { label: "changes and changes back", statuses: ["done", "todo"] as const },
  ])("holds nothing when the Task's status $label while Linear is asked about the assignee", async ({ statuses }) => {
    const { tasks, syncLogs, task, apply, findUserId } = await setup();
    const hold = vi.spyOn(tasks, "holdTrackerStatus");
    findUserId.mockImplementationOnce(async () => {
      for (const status of statuses) await tasks.updateByTenantAndId("tenant-a", task.id, { status });
      return null;
    });

    const result = await apply({
      state: LINEAR_STATES.canceled,
      assignee: LINEAR_USERS.bob,
      updatedFrom: { stateId: LINEAR_STATES.todo.id, assigneeId: LINEAR_USERS.alice.id },
    });

    expect(result).toMatchObject({ outcome: "conflict", patch: { assignee: "bob@agency.test" } });
    expect(findUserId).toHaveBeenCalledOnce();
    await expect(hold.mock.results[0]!.value).resolves.toBe(false);
    expect(await syncLogs.listByTenant("tenant-a")).toHaveLength(1);
    expect(await statusMirrored(tasks, task, "linearIssueId")).toBe(false);
  });

  it.each([
    { label: "an assignee change", change: assigned(LINEAR_USERS.bob) },
    { label: "a state AgencyOS maps", change: { state: LINEAR_STATES.done, updatedFrom: { stateId: LINEAR_STATES.todo.id } } },
    { label: "the Task's own state", change: { state: LINEAR_STATES.todo, updatedFrom: { stateId: LINEAR_STATES.done.id } } },
    { label: "a title edit on a canceled issue", change: { title: "Hijacked", state: LINEAR_STATES.canceled, updatedFrom: { title: "Draft homepage" } } },
  ])("reads and holds nothing for $label", async ({ change }) => {
    const { tasks, task, apply } = await setup();
    const read = vi.spyOn(tasks, "getStatusRevision");
    const hold = vi.spyOn(tasks, "holdTrackerStatus");

    await apply(change);

    expect(read).not.toHaveBeenCalled();
    expect(hold).not.toHaveBeenCalled();
    expect(await statusMirrored(tasks, task, "linearIssueId")).toBe(false);
  });

  it.each(["getStatusRevision", "holdTrackerStatus"] as const)(
    "fails the event with nothing applied or logged when %s fails, and the resend holds and logs once",
    async (method) => {
      const { tasks, syncLogs, task, apply, findUserId } = await setup();
      const failure = new Error("Synthetic storage failure");
      vi.spyOn(tasks, method).mockRejectedValueOnce(failure);
      const change = {
        state: LINEAR_STATES.canceled,
        assignee: LINEAR_USERS.bob,
        updatedFrom: { stateId: LINEAR_STATES.todo.id, assigneeId: LINEAR_USERS.alice.id },
      };

      await expect(apply(change)).rejects.toBe(failure);
      expect(findUserId).toHaveBeenCalledTimes(method === "getStatusRevision" ? 0 : 1);
      expect(await tasks.getByTenantAndId("tenant-a", task.id)).toEqual(task);
      expect(await syncLogs.listByTenant("tenant-a")).toEqual([]);

      const resent = await apply(change);

      expect(resent).toMatchObject({ outcome: "conflict", patch: { assignee: "bob@agency.test" } });
      expect(await syncLogs.listByTenant("tenant-a")).toHaveLength(1);
      expect(await statusMirrored(tasks, task, "linearIssueId")).toBe(true);
    },
  );

  it("holds nothing for an issue the Task is no longer linked to, so the next push sends the status to the issue that replaced it", async () => {
    const { tasks, syncLogs, task, apply } = await setup();
    // A push found the issue deleted and created another with the status it
    // claimed; AgencyOS changed the status meanwhile. The link keeps the same
    // revision the deleted issue had taken.
    const pushed = await tasks.claimTrackerPush("tenant-a", task.id, "linearIssueId", { token: "push", now: new Date() });
    await tasks.finishTrackerPush("tenant-a", task.id, "linearIssueId", "push", undefined, pushed!.statusRevision);
    const replacing = await tasks.claimTrackerPush("tenant-a", task.id, "linearIssueId", { token: "replace", now: new Date() });
    await tasks.updateByTenantAndId("tenant-a", task.id, { status: "done" });
    const hold = vi.spyOn(tasks, "holdTrackerStatus");
    // The deleted issue's Canceled arrives with the Task as read before the
    // link; the link lands while Linear is asked who Carol is.
    const findUserId = vi.fn(async () => {
      await tasks.completeTrackerLink(
        "tenant-a",
        task.id,
        "linearIssueId",
        "replace",
        "7d0c1a52-6f2e-4c55-9a3b-0c4d5e6f7a8b",
        undefined,
        replacing!.statusRevision,
      );
      return null;
    });

    const result = await applyLinearIssueUpdate({
      event: linearIssueUpdateEventSchema.parse(
        issueUpdatePayload({
          state: LINEAR_STATES.canceled,
          assignee: LINEAR_USERS.bob,
          updatedFrom: { stateId: LINEAR_STATES.todo.id, assigneeId: LINEAR_USERS.alice.id },
        }),
      ),
      task,
      tasks,
      syncLogs,
      findUserId,
    });

    expect(result).toMatchObject({ outcome: "conflict", patch: { assignee: "bob@agency.test" } });
    expect(findUserId).toHaveBeenCalledOnce();
    await expect(hold.mock.results[0]!.value).resolves.toBe(false);
    expect(await syncLogs.listByTenant("tenant-a")).toHaveLength(1);
    expect(await statusMirrored(tasks, task, "linearIssueId")).toBe(false);
  });

  it("holds nothing for an issue whose Task is gone, and logs the conflict as before", async () => {
    const { tasks, syncLogs, task } = await setup();
    const hold = vi.spyOn(tasks, "holdTrackerStatus");

    const result = await applyLinearIssueUpdate({
      event: linearIssueUpdateEventSchema.parse(
        issueUpdatePayload({ state: LINEAR_STATES.canceled, updatedFrom: { stateId: LINEAR_STATES.todo.id } }),
      ),
      task: { ...task, id: "deleted-task" },
      tasks,
      syncLogs,
      findUserId: async () => null,
    });

    expect(result).toMatchObject({ outcome: "conflict", patch: {} });
    expect(hold).not.toHaveBeenCalled();
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([
      expect.objectContaining({ outcome: "conflict", taskId: "deleted-task" }),
    ]);
  });
});
