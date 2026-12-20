import { afterEach, describe, expect, it, vi } from "vitest";
import { LinearClientError } from "./linear-client";
import {
  createInMemoryTaskRepository,
  type LinearAssigneeMatch,
  type TaskRepository,
  type TaskUpdateRecord,
  type TrackerLinkField,
} from "@/lib/tasks/task-repository";
import type { Task } from "@/lib/tasks/schemas";
import {
  applyLinearIssueUpdate,
  LinearAssigneeCheckDeferredError,
  LinearPushUnderWayError,
} from "./apply-linear-webhook";
import { linearIssueUpdateEventSchema } from "./linear-webhook-schemas";
import { syncTaskToLinear } from "./push-task-to-linear";
import { createInMemorySyncLogRepository } from "./sync-log-repository";
import {
  issueUpdatePayload,
  LINEAR_ISSUE_ID,
  LINEAR_STATES,
  LINEAR_USERS,
  type IssueUpdateOptions,
} from "./testing/linear-webhook-fixtures";
import { createUuidLinearClient } from "./testing/uuid-linear-client";

// The issue a push linked in place of a deleted one.
const NEW_ISSUE_ID = "7d0c1a52-6f2e-4c55-9a3b-0c4d5e6f7a8b";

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
    expect(update).toHaveBeenCalledExactlyOnceWith("tenant-a", task.id, { status: "in_progress" }, {
      record: LINEAR_ISSUE_ID,
      version: new Date("2026-12-10T11:59:59.000Z"),
      waitsForPush: true,
      now: expect.any(Date),
      known: [],
    });
    expect(read).not.toHaveBeenCalled();
    expect(await statusMirrored(tasks, task, "linearIssueId")).toBe(false);
    expect(await statusMirrored(tasks, task, "mondayItemId")).toBe(false);
  });

  it("holds a state with no AgencyOS status for Linear, changing no Task field, and logs the conflict once", async () => {
    const { tasks, syncLogs, task, apply } = await setup({ mondayItemId: "2000000001" });
    const hold = vi.spyOn(tasks, "holdTrackerStatus");

    const result = await apply({ state: LINEAR_STATES.canceled, updatedFrom: { stateId: LINEAR_STATES.todo.id } });

    expect(result).toMatchObject({ outcome: "conflict", patch: {} });
    expect(hold).toHaveBeenCalledExactlyOnceWith(
      "tenant-a",
      task.id,
      "linearIssueId",
      LINEAR_ISSUE_ID,
      { status: "todo", statusRevision: 0, keptRevision: null },
      { version: new Date("2026-12-10T11:59:59.000Z"), waitsForPush: true, now: expect.any(Date) },
    );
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
    // While Linear is asked who Carol is, a push of the Task's status claims,
    // AgencyOS changes the status, and the push lands after the cancel and finishes.
    findUserId.mockImplementationOnce(async () => {
      const older = await tasks.claimTrackerPush("tenant-a", task.id, "linearIssueId", { token: "older", now: new Date() });
      await tasks.updateByTenantAndId("tenant-a", task.id, { status: "done" });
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

  it("holds and applies nothing for an issue a push replaced while Linear was asked about the assignee, so the next push sends the status to the new issue", async () => {
    const { tasks, syncLogs, task } = await setup();
    // Linear took the Task's status from a first push.
    const pushed = await tasks.claimTrackerPush("tenant-a", task.id, "linearIssueId", { token: "push", now: new Date() });
    await tasks.finishTrackerPush("tenant-a", task.id, "linearIssueId", "push", undefined, pushed!.statusRevision);
    const hold = vi.spyOn(tasks, "holdTrackerStatus");
    const update = vi.spyOn(tasks, "updateByTenantAndId");
    // While Linear is asked who Carol is, a push finds the issue deleted,
    // AgencyOS changes the status, and the push links a new issue with the
    // revision it claimed, the one the deleted issue had taken.
    const findUserId = vi.fn(async () => {
      const replacing = await tasks.claimTrackerPush("tenant-a", task.id, "linearIssueId", { token: "replace", now: new Date() });
      await tasks.updateByTenantAndId("tenant-a", task.id, { status: "done" });
      await tasks.completeTrackerLink("tenant-a", task.id, "linearIssueId", "replace", NEW_ISSUE_ID, undefined, replacing!.statusRevision);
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

    expect(result).toEqual({
      outcome: "ignored",
      taskId: task.id,
      patch: {},
      rejectedFields: [],
      message: "No AgencyOS task is linked to this Linear issue",
    });
    expect(findUserId).toHaveBeenCalledOnce();
    await expect(hold.mock.results[0]!.value).resolves.toBe(false);
    // The only write is AgencyOS's own save of the status.
    expect(update).toHaveBeenCalledOnce();
    expect(await tasks.getByTenantAndId("tenant-a", task.id)).toMatchObject({
      status: "done",
      assignee: "carol@agency.test",
      linearIssueId: NEW_ISSUE_ID,
    });
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([]);
    expect(await statusMirrored(tasks, task, "linearIssueId")).toBe(false);
  });

  it("applies nothing from an issue the Task it is given is no longer linked to, and reads nothing", async () => {
    const { tasks, syncLogs, task, findUserId } = await setup();
    const read = vi.spyOn(tasks, "getLinearReportState");

    const result = await applyLinearIssueUpdate({
      event: linearIssueUpdateEventSchema.parse(issueUpdatePayload({ assignee: LINEAR_USERS.bob, updatedFrom: { assigneeId: null } })),
      task: { ...task, linearIssueId: NEW_ISSUE_ID },
      tasks,
      syncLogs,
      findUserId,
    });

    expect(result).toMatchObject({ outcome: "ignored", patch: {}, message: "No AgencyOS task is linked to this Linear issue" });
    expect(read).not.toHaveBeenCalled();
    expect(findUserId).not.toHaveBeenCalled();
    expect(await tasks.getByTenantAndId("tenant-a", task.id)).toEqual(task);
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([]);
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

// The version AgencyOS's last push to Linear stored: the fixture's default report version.
const PUSHED = new Date("2026-12-10T11:59:59.000Z");
const after = (ms: number) => new Date(PUSHED.getTime() + ms).toISOString();
const NOT_NEWER = "This Linear change is no newer than the issue as AgencyOS last pushed it, so the Task was left as it is.";
const CANCELED_CONFLICT = 'Linear status "Canceled" has no AgencyOS equivalent, so the Task status was left as it is.';
// A Canceled report no newer than AgencyOS's last push: a push landed after it.
const OVERTAKEN_CANCEL = `${CANCELED_CONFLICT} A push from AgencyOS landed in Linear after this change, so it was not applied, and Linear may no longer hold that status.`;

/** The versions a push keeps whose answer showed the issue holding the Task's assignee and status. */
const pushedAt = (version: Date) => ({ issue: version, status: version, assignee: version });

/** Stores `version` as a push Linear carried out does: with the finish of its claim on the Task. */
const savePushedVersion = async (tasks: TaskRepository, task: Task, version: Date) => {
  await tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", { token: "pushed", now: new Date() });
  await tasks.finishTrackerPush(task.tenantId, task.id, "linearIssueId", "pushed", undefined, undefined, pushedAt(version));
};

/** Takes the Task's claim on Linear, as a push under way holds it. */
const pushUnderWay = (tasks: TaskRepository, task: Task, token = "under-way") =>
  tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", { token, now: new Date() });

/** The event Linear sends for `options`, without `data.updatedAt`. */
const withoutVersion = (options: IssueUpdateOptions) => {
  const payload = issueUpdatePayload(options);
  const { updatedAt: _version, ...data } = payload.data;
  return linearIssueUpdateEventSchema.parse({ ...payload, data });
};

/** A call that waits, once reached, until the test opens it. */
const gate = () => {
  let entered = () => undefined as void;
  let open = () => undefined as void;
  const reached = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const released = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { reached, released, entered: () => entered(), open: () => open() };
};

const canceledWithBob = {
  state: LINEAR_STATES.canceled,
  assignee: LINEAR_USERS.bob,
  updatedFrom: { stateId: LINEAR_STATES.todo.id, assigneeId: LINEAR_USERS.alice.id },
};

/** A report older than AgencyOS's last push whose only conflict is a new assignee Linear names by id alone. */
const olderUnnamedAssignee = () => {
  const payload = issueUpdatePayload({ assignee: null, updatedFrom: { assigneeId: LINEAR_USERS.alice.id }, updatedAt: after(-1) });
  return { ...payload, data: { ...payload.data, assigneeId: LINEAR_USERS.bob.id } };
};

describe("applyLinearIssueUpdate and Linear's version of the issue", () => {
  it("ignores Linear's report of AgencyOS's own push: changes nothing, logs nothing, reads no match and asks Linear nothing", async () => {
    const { tasks, syncLogs, task, findUserId } = await setup({ assignee: "jdoe" });
    // The push sent In Progress and Alice ("jdoe"); AgencyOS has saved Done and Carol since.
    await savePushedVersion(tasks, task, PUSHED);
    const moved = (await tasks.updateByTenantAndId("tenant-a", task.id, { status: "done", assignee: "carol@agency.test" }))!;
    const spies = (["getLinearAssigneeMatch", "getStatusRevision", "holdTrackerStatus", "updateByTenantAndId"] as const).map(
      (method) => vi.spyOn(tasks, method),
    );

    const result = await applyLinearIssueUpdate({
      event: linearIssueUpdateEventSchema.parse(
        issueUpdatePayload({
          state: LINEAR_STATES.inProgress,
          assignee: LINEAR_USERS.alice,
          updatedFrom: { stateId: LINEAR_STATES.todo.id, assigneeId: null },
          updatedAt: PUSHED.toISOString(),
        }),
      ),
      task: moved,
      tasks,
      syncLogs,
      findUserId,
    });

    expect(result).toEqual({ outcome: "ignored", taskId: task.id, patch: {}, rejectedFields: [], message: NOT_NEWER });
    expect(await tasks.getByTenantAndId("tenant-a", task.id)).toEqual(moved);
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([]);
    expect(findUserId).not.toHaveBeenCalled();
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });

  it("ignores a report older than AgencyOS's last push, even a resend of a real change", async () => {
    const { tasks, syncLogs, task, apply } = await setup();
    await savePushedVersion(tasks, task, PUSHED);

    const result = await apply({ state: LINEAR_STATES.done, updatedFrom: { stateId: LINEAR_STATES.todo.id }, updatedAt: after(-1) });

    expect(result).toMatchObject({ outcome: "ignored", patch: {}, message: NOT_NEWER });
    expect(await tasks.getByTenantAndId("tenant-a", task.id)).toEqual(task);
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([]);
  });

  it("logs a Canceled report older than AgencyOS's last push as a conflict Linear may no longer hold, and holds, writes, reads and asks nothing else", async () => {
    const { tasks, syncLogs, task, findUserId } = await setup({ assignee: "jdoe" });
    await savePushedVersion(tasks, task, PUSHED);
    const spies = (["getLinearAssigneeMatch", "getStatusRevision", "holdTrackerStatus", "updateByTenantAndId"] as const).map(
      (method) => vi.spyOn(tasks, method),
    );

    const result = await applyLinearIssueUpdate({
      event: linearIssueUpdateEventSchema.parse(issueUpdatePayload({ ...canceledWithBob, updatedAt: after(-1) })),
      task,
      tasks,
      syncLogs,
      findUserId,
    });

    expect(result).toEqual({ outcome: "ignored", taskId: task.id, patch: {}, rejectedFields: [], message: NOT_NEWER });
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([
      expect.objectContaining({
        taskId: task.id,
        linearIssueId: LINEAR_ISSUE_ID,
        direction: "inbound",
        outcome: "conflict",
        message: OVERTAKEN_CANCEL,
        details: { identifier: "ENG-123", patch: {}, linearStateType: "canceled" },
      }),
    ]);
    expect(findUserId).not.toHaveBeenCalled();
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    expect(await tasks.getByTenantAndId("tenant-a", task.id)).toEqual(task);
    expect((await tasks.getStatusRevision("tenant-a", task.id, "linearIssueId"))?.keptRevision).toBeNull();
  });

  it("fails the event when the entry for a Canceled report not newer cannot be written, so Linear's resend logs it once", async () => {
    const { tasks, syncLogs, task, apply } = await setup();
    await savePushedVersion(tasks, task, PUSHED);
    const failure = new Error("Synthetic storage failure");
    vi.spyOn(syncLogs, "append").mockRejectedValueOnce(failure);
    const change = { state: LINEAR_STATES.canceled, updatedFrom: { stateId: LINEAR_STATES.todo.id }, updatedAt: after(-1) };

    await expect(apply(change)).rejects.toBe(failure);
    const resent = await apply(change);

    expect(resent).toMatchObject({ outcome: "ignored", message: NOT_NEWER });
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([expect.objectContaining({ message: OVERTAKEN_CANCEL })]);
  });

  it.each([
    // The Task's "jdoe" is Alice's display name, so the report reads as a change of assignee.
    [
      "Linear's report of AgencyOS's own push of the assignee, which left Canceled as Linear held it",
      issueUpdatePayload({ state: LINEAR_STATES.canceled, ...assigned(LINEAR_USERS.alice), updatedAt: PUSHED.toISOString() }),
    ],
    ["an older report whose only conflict is its assignee", olderUnnamedAssignee()],
  ])("logs nothing for %s: from a report not newer, only a move to a state AgencyOS has no status for is logged", async (_label, payload) => {
    const { tasks, syncLogs, task, findUserId } = await setup({ assignee: "jdoe" });
    await savePushedVersion(tasks, task, PUSHED);

    const result = await applyLinearIssueUpdate({ event: linearIssueUpdateEventSchema.parse(payload), task, tasks, syncLogs, findUserId });

    expect(result).toEqual({ outcome: "ignored", taskId: task.id, patch: {}, rejectedFields: [], message: NOT_NEWER });
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([]);
    expect(await tasks.getByTenantAndId("tenant-a", task.id)).toEqual(task);
    expect(findUserId).not.toHaveBeenCalled();
  });

  it("applies a change newer than AgencyOS's last push, and leaves the stored version as that push stored it", async () => {
    const { tasks, syncLogs, task, apply } = await setup();
    await savePushedVersion(tasks, task, PUSHED);

    const result = await apply({ state: LINEAR_STATES.done, updatedFrom: { stateId: LINEAR_STATES.todo.id }, updatedAt: after(1) });

    expect(result).toMatchObject({ outcome: "success", patch: { status: "done" } });
    expect(await tasks.getByTenantAndId("tenant-a", task.id)).toMatchObject({ status: "done" });
    expect(await syncLogs.listByTenant("tenant-a")).toHaveLength(1);
    expect((await tasks.getLinearReportState("tenant-a", task.id, new Date()))?.seenAt).toEqual(PUSHED);
  });

  it("applies as before when no version is stored, or the report carries none", async () => {
    const unversioned = await setup();
    const versioned = await setup();
    await savePushedVersion(versioned.tasks, versioned.task, PUSHED);
    const change = { state: LINEAR_STATES.done, updatedFrom: { stateId: LINEAR_STATES.todo.id } };

    const anyVersion = await unversioned.apply({ ...change, updatedAt: after(-60_000) });
    const none = await applyLinearIssueUpdate({
      event: withoutVersion(change),
      task: versioned.task,
      tasks: versioned.tasks,
      syncLogs: versioned.syncLogs,
      findUserId: async () => null,
    });

    expect(anyVersion).toMatchObject({ outcome: "success", patch: { status: "done" } });
    expect(none).toMatchObject({ outcome: "success", patch: { status: "done" } });
  });

  it.each<[string, unknown]>([
    ["no fraction digits", "2026-12-10T11:59:59Z"],
    ["one fraction digit", "2026-12-10T11:59:59.1Z"],
    ["two fraction digits", "2026-12-10T11:59:59.12Z"],
    ["six fraction digits", "2026-12-10T11:59:59.123456Z"],
    ["an offset in place of Z", "2026-12-10T11:59:59.000+00:00"],
    ["a number", Date.parse("2026-12-10T11:59:59.000Z")],
    ["null", null],
    ["longer than 64 characters", `2026-12-10T11:59:59.000Z${" ".repeat(48)}`],
  ])("applies as before a report whose version has %s, not Linear's form", async (_label, value) => {
    const { tasks, syncLogs, task } = await setup();
    // Each value would read as older than this one, if it were read.
    await savePushedVersion(tasks, task, new Date("2026-12-10T11:59:59.900Z"));
    const payload = issueUpdatePayload({ state: LINEAR_STATES.done, updatedFrom: { stateId: LINEAR_STATES.todo.id } });

    const result = await applyLinearIssueUpdate({
      event: linearIssueUpdateEventSchema.parse({ ...payload, data: { ...payload.data, updatedAt: value } }),
      task,
      tasks,
      syncLogs,
      findUserId: async () => null,
    });

    expect(result).toMatchObject({ outcome: "success", patch: { status: "done" } });
  });

  it("changes and logs nothing, at once, for a report that matches the Task, even while a push is under way", async () => {
    const { tasks, syncLogs, task, apply } = await setup({ status: "in_progress" });
    await pushUnderWay(tasks, task);
    const read = vi.spyOn(tasks, "getLinearReportState");

    const result = await apply({ state: LINEAR_STATES.inProgress, updatedFrom: { stateId: LINEAR_STATES.todo.id } });

    expect(result).toMatchObject({ outcome: "unchanged", patch: {} });
    expect(read).not.toHaveBeenCalled();
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([]);
  });

  it("throws LinearPushUnderWayError for a report newer than the stored version while a push of the Task to Linear holds a live claim, changing, holding, asking and logging nothing", async () => {
    const { tasks, syncLogs, task, findUserId } = await setup({ assignee: "jdoe" });
    await savePushedVersion(tasks, task, PUSHED);
    await pushUnderWay(tasks, task);
    const spies = (["getLinearAssigneeMatch", "getStatusRevision", "holdTrackerStatus", "updateByTenantAndId"] as const).map(
      (method) => vi.spyOn(tasks, method),
    );

    const attempt = applyLinearIssueUpdate({
      event: linearIssueUpdateEventSchema.parse(issueUpdatePayload({ ...canceledWithBob, updatedAt: after(1) })),
      task,
      tasks,
      syncLogs,
      findUserId,
    });

    await expect(attempt).rejects.toBeInstanceOf(LinearPushUnderWayError);
    expect(findUserId).not.toHaveBeenCalled();
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    expect(await tasks.getByTenantAndId("tenant-a", task.id)).toEqual(task);
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([]);
  });

  it("ignores, without waiting, a report not newer than the stored version while a push is under way", async () => {
    const { tasks, task, apply } = await setup();
    await savePushedVersion(tasks, task, PUSHED);
    await pushUnderWay(tasks, task);

    const result = await apply({ state: LINEAR_STATES.done, updatedFrom: { stateId: LINEAR_STATES.todo.id } });

    expect(result).toMatchObject({ outcome: "ignored", patch: {}, message: NOT_NEWER });
  });

  it.each([
    ["a canceled state it would hold", canceledWithBob],
    ["a status it would apply", { ...canceledWithBob, state: LINEAR_STATES.done }],
  ])(
    "throws LinearPushUnderWayError, writing nothing, when a push takes the claim while Linear is asked about the assignee of %s",
    async (_label, change) => {
      const { tasks, syncLogs, task, apply, findUserId } = await setup({ assignee: "jdoe" });
      findUserId.mockImplementationOnce(async () => {
        await pushUnderWay(tasks, task);
        return LINEAR_USERS.alice.id;
      });

      await expect(apply(change)).rejects.toBeInstanceOf(LinearPushUnderWayError);

      expect(findUserId).toHaveBeenCalledOnce();
      expect(await tasks.getByTenantAndId("tenant-a", task.id)).toEqual(task);
      expect(await tasks.getStatusRevision("tenant-a", task.id, "linearIssueId")).toEqual({
        status: "todo",
        statusRevision: 0,
        keptRevision: null,
      });
      expect(await syncLogs.listByTenant("tenant-a")).toEqual([]);
    },
  );

  it("throws LinearPushUnderWayError when a push under way at the write finished, without a newer version, before the refusal was read", async () => {
    const { tasks, syncLogs, task, apply } = await setup();
    const update = tasks.updateByTenantAndId;
    vi.spyOn(tasks, "updateByTenantAndId").mockImplementationOnce(async (...args) => {
      await pushUnderWay(tasks, task, "short");
      const refused = await update(...args);
      await tasks.finishTrackerPush("tenant-a", task.id, "linearIssueId", "short");
      return refused;
    });

    await expect(apply({ state: LINEAR_STATES.done, updatedFrom: { stateId: LINEAR_STATES.todo.id } })).rejects.toBeInstanceOf(
      LinearPushUnderWayError,
    );
    expect(await tasks.getByTenantAndId("tenant-a", task.id)).toEqual(task);
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([]);
  });

  it("ignores the report when a push stores a newer version while Linear is asked about the assignee", async () => {
    const { tasks, syncLogs, task, apply, findUserId } = await setup({ assignee: "jdoe" });
    await savePushedVersion(tasks, task, PUSHED);
    findUserId.mockImplementationOnce(async () => {
      await pushUnderWay(tasks, task, "newer");
      await tasks.finishTrackerPush("tenant-a", task.id, "linearIssueId", "newer", undefined, undefined, pushedAt(new Date(after(2))));
      return LINEAR_USERS.alice.id;
    });

    const result = await apply({ ...canceledWithBob, state: LINEAR_STATES.done, updatedAt: after(1) });

    expect(result).toMatchObject({ outcome: "ignored", patch: {}, message: NOT_NEWER });
    expect(findUserId).toHaveBeenCalledOnce();
    expect(await tasks.getByTenantAndId("tenant-a", task.id)).toEqual(task);
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([]);
  });

  it("logs Canceled as a conflict Linear may no longer hold, holding nothing, when a push stores a newer version while Linear is asked about the assignee", async () => {
    const { tasks, syncLogs, task, apply, findUserId } = await setup({ assignee: "jdoe" });
    await savePushedVersion(tasks, task, PUSHED);
    findUserId.mockImplementationOnce(async () => {
      await pushUnderWay(tasks, task, "newer");
      await tasks.finishTrackerPush("tenant-a", task.id, "linearIssueId", "newer", undefined, undefined, pushedAt(new Date(after(2))));
      return LINEAR_USERS.alice.id;
    });

    const result = await apply({ ...canceledWithBob, updatedAt: after(1) });

    expect(result).toMatchObject({ outcome: "ignored", patch: {}, message: NOT_NEWER });
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([expect.objectContaining({ outcome: "conflict", message: OVERTAKEN_CANCEL })]);
    expect(await tasks.getByTenantAndId("tenant-a", task.id)).toEqual(task);
    expect(await statusMirrored(tasks, task, "linearIssueId")).toBe(false);
  });

  it("logs Canceled as a conflict Linear may no longer hold, keeping its hold, when a push stores a newer version between the hold and the write of the assignee the same change moved", async () => {
    const { tasks, syncLogs, task, apply } = await setup({ assignee: "jdoe" });
    await savePushedVersion(tasks, task, PUSHED);
    const hold = tasks.holdTrackerStatus;
    vi.spyOn(tasks, "holdTrackerStatus").mockImplementationOnce(async (...args) => {
      const made = await hold(...args);
      await pushUnderWay(tasks, task, "newer");
      await tasks.finishTrackerPush("tenant-a", task.id, "linearIssueId", "newer", undefined, undefined, pushedAt(new Date(after(2))));
      return made;
    });

    const result = await apply({ ...canceledWithBob, updatedAt: after(1) });

    expect(result).toMatchObject({ outcome: "ignored", patch: {}, message: NOT_NEWER });
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([expect.objectContaining({ outcome: "conflict", message: OVERTAKEN_CANCEL })]);
    expect(await tasks.getByTenantAndId("tenant-a", task.id)).toEqual(task);
    expect(await statusMirrored(tasks, task, "linearIssueId")).toBe(true);
  });

  it("holds Canceled newer than the stored version as before, and logs the conflict once", async () => {
    const { tasks, syncLogs, task, apply } = await setup();
    await savePushedVersion(tasks, task, PUSHED);

    const result = await apply({ state: LINEAR_STATES.canceled, updatedFrom: { stateId: LINEAR_STATES.todo.id }, updatedAt: after(1) });

    expect(result).toMatchObject({ outcome: "conflict", patch: {} });
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([expect.objectContaining({ outcome: "conflict" })]);
    expect(await statusMirrored(tasks, task, "linearIssueId")).toBe(true);
  });

  it("keeps no Canceled reported before an older push landed, once that push stored its version, so the next push sends AgencyOS's newer status, and logs it as a conflict Linear may no longer hold", async () => {
    const tasks = createInMemoryTaskRepository();
    const syncLogs = createInMemorySyncLogRepository();
    let version = Date.parse("2026-12-10T11:00:00.000Z");
    const versionAt = () => new Date((version += 1));
    const linear = createUuidLinearClient({}, { versionAt });
    const toLinear = syncTaskToLinear({ tasks, syncLogs, getLinear: () => linear.client });
    const created = await tasks.create({ tenantId: "tenant-a", projectId: "p", title: "Draft", description: "", status: "todo", assignee: null });
    await toLinear(created);
    const id = created.id;
    const issueId = (await tasks.getByTenantAndId("tenant-a", id))!.linearIssueId!;
    let canceledAt = "";
    const deliver = async () =>
      applyLinearIssueUpdate({
        event: linearIssueUpdateEventSchema.parse(
          issueUpdatePayload({
            issueId,
            title: "Draft",
            description: "",
            state: LINEAR_STATES.canceled,
            assignee: null,
            updatedFrom: { stateId: LINEAR_STATES.todo.id },
            updatedAt: canceledAt,
          }),
        ),
        task: (await tasks.getByTenantAndId("tenant-a", id))!,
        tasks,
        syncLogs,
        findUserId: async () => null,
      });

    // AgencyOS: In Progress. Its push to Linear is under way.
    const write = gate();
    const updateIssue = linear.client.updateIssue;
    linear.client.updateIssue = async (issue, input) => {
      if (input.status === "started") {
        write.entered();
        await write.released;
      }
      return updateIssue(issue, input);
    };
    const pushing = toLinear((await tasks.updateByTenantAndId("tenant-a", id, { status: "in_progress" }))!);
    await write.reached;

    // Someone cancels the issue in Linear before the push lands; the report waits for the push.
    const canceled = versionAt();
    canceledAt = canceled.toISOString();
    linear.issues.set(issueId, { ...linear.issues.get(issueId)!, status: null, updatedAt: canceled });
    await expect(deliver()).rejects.toBeInstanceOf(LinearPushUnderWayError);

    // AgencyOS: Done. Its push gives way; the push under way pushes again once it finishes, and that claim waits.
    const claim = tasks.claimTrackerPush;
    const again = gate();
    let claims = 0;
    vi.spyOn(tasks, "claimTrackerPush").mockImplementation(async (...args) => {
      if ((claims += 1) === 2) {
        again.entered();
        await again.released;
      }
      return claim(...args);
    });
    expect(await toLinear((await tasks.updateByTenantAndId("tenant-a", id, { status: "done" }))!)).toMatchObject({
      status: "superseded",
    });

    // The push lands over the cancel and finishes; Linear sends the report again before the next push claims.
    write.open();
    await again.reached;
    const resent = await deliver();
    again.open();
    await pushing;

    expect(resent).toMatchObject({ outcome: "ignored", patch: {}, message: NOT_NEWER });
    expect({ task: (await tasks.getByTenantAndId("tenant-a", id))!.status, issue: linear.issues.get(issueId)!.status }).toEqual({
      task: "done",
      issue: "completed",
    });
    // Logged though the push of In Progress has since moved Linear off Canceled.
    expect((await syncLogs.listByTenant("tenant-a")).filter((entry) => entry.direction === "inbound")).toEqual([
      expect.objectContaining({ outcome: "conflict", message: OVERTAKEN_CANCEL }),
    ]);
  });

  it.each([
    ["applies a status", { state: LINEAR_STATES.done, updatedFrom: { stateId: LINEAR_STATES.todo.id } }, "success", false],
    ["holds a canceled state", { state: LINEAR_STATES.canceled, updatedFrom: { stateId: LINEAR_STATES.todo.id } }, "conflict", true],
  ] as const)(
    "%s at once, as before versions, for a report without a version while a push is under way: no version could decide it",
    async (_label, change, outcome, held) => {
      const { tasks, syncLogs, task } = await setup();
      await pushUnderWay(tasks, task);

      const result = await applyLinearIssueUpdate({
        event: withoutVersion(change),
        task,
        tasks,
        syncLogs,
        findUserId: async () => null,
      });

      expect(result).toMatchObject({ outcome });
      expect(await syncLogs.listByTenant("tenant-a")).toHaveLength(1);
      expect((await tasks.getStatusRevision("tenant-a", task.id, "linearIssueId"))?.keptRevision).toBe(held ? 0 : null);
      expect(await tasks.getLinearReportState("tenant-a", task.id, new Date())).toMatchObject({ pushLive: true });
    },
  );

  it.each([
    [
      "applies a status",
      { state: LINEAR_STATES.done, updatedFrom: { stateId: LINEAR_STATES.todo.id } },
      "success",
      false,
      ["Applied Linear status to the Task."],
    ],
    [
      "holds a canceled state",
      { state: LINEAR_STATES.canceled, updatedFrom: { stateId: LINEAR_STATES.todo.id } },
      "conflict",
      true,
      // Newest first: the report not newer is logged too, as a state no push sends.
      [CANCELED_CONFLICT, OVERTAKEN_CANCEL],
    ],
  ] as const)(
    "%s at once while a push is under way for a Task whose assignee the last push matched to no single Linear user, since that push keeps no version, and still ignores a report not newer",
    async (_label, change, outcome, held, logged) => {
      // Carol is no Linear user, so a push of the Task keeps no version.
      const { tasks, syncLogs, task, apply } = await setup();
      await savePushedMatch(tasks, task, { name: "carol@agency.test", userId: null });
      await savePushedVersion(tasks, task, PUSHED);
      await pushUnderWay(tasks, task);

      const stale = await apply({ ...change, updatedAt: after(-1) });
      const result = await apply({ ...change, updatedAt: after(1) });

      expect(stale).toMatchObject({ outcome: "ignored", message: NOT_NEWER });
      expect(result).toMatchObject({ outcome });
      expect((await syncLogs.listByTenant("tenant-a")).map((entry) => entry.message)).toEqual(logged);
      expect((await tasks.getStatusRevision("tenant-a", task.id, "linearIssueId"))?.keptRevision).toBe(held ? 0 : null);
    },
  );

  it("waits as before for a push under way once the Task's assignee is no longer the name the last push matched to no Linear user", async () => {
    const { tasks, syncLogs, task } = await setup();
    await savePushedMatch(tasks, task, { name: "carol@agency.test", userId: null });
    const reassigned = (await tasks.updateByTenantAndId("tenant-a", task.id, { assignee: "jdoe" }))!;
    await pushUnderWay(tasks, task);

    const attempt = applyLinearIssueUpdate({
      event: linearIssueUpdateEventSchema.parse(issueUpdatePayload({ state: LINEAR_STATES.done, updatedFrom: { stateId: LINEAR_STATES.todo.id } })),
      task: reassigned,
      tasks,
      syncLogs,
      findUserId: async () => null,
    });

    await expect(attempt).rejects.toBeInstanceOf(LinearPushUnderWayError);
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([]);
  });

  it("throws LinearPushUnderWayError, logging and holding nothing, for a Canceled-only report whose hold meets a push that claimed after the early check", async () => {
    const { tasks, syncLogs, task, apply } = await setup();
    const read = tasks.getStatusRevision;
    vi.spyOn(tasks, "getStatusRevision").mockImplementationOnce(async (...args) => {
      const seen = await read(...args);
      await pushUnderWay(tasks, task, "after-the-check");
      return seen;
    });

    await expect(apply({ state: LINEAR_STATES.canceled, updatedFrom: { stateId: LINEAR_STATES.todo.id } })).rejects.toBeInstanceOf(
      LinearPushUnderWayError,
    );
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([]);
    expect(await tasks.getStatusRevision("tenant-a", task.id, "linearIssueId")).toEqual({
      status: "todo",
      statusRevision: 0,
      keptRevision: null,
    });
  });

  it("tries again, holding and logging nothing, when a push held a live claim as the hold landed and finished, keeping nothing, before the refusal was read", async () => {
    const { tasks, syncLogs, task, apply } = await setup();
    const hold = tasks.holdTrackerStatus;
    vi.spyOn(tasks, "holdTrackerStatus").mockImplementationOnce(async (...args) => {
      // A push of the Task claims as the hold reaches storage; Linear refuses it, so it finishes keeping nothing.
      await pushUnderWay(tasks, task, "refused");
      const made = await hold(...args);
      await tasks.finishTrackerPush("tenant-a", task.id, "linearIssueId", "refused");
      return made;
    });
    const change = { state: LINEAR_STATES.canceled, updatedFrom: { stateId: LINEAR_STATES.todo.id } };

    await expect(apply(change)).rejects.toBeInstanceOf(LinearPushUnderWayError);
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([]);
    expect((await tasks.getStatusRevision("tenant-a", task.id, "linearIssueId"))?.keptRevision).toBeNull();

    const tried = await apply(change);

    expect(tried).toMatchObject({ outcome: "conflict", patch: {} });
    expect(await syncLogs.listByTenant("tenant-a")).toHaveLength(1);
    expect(await statusMirrored(tasks, task, "linearIssueId")).toBe(true);
  });

  it("keeps Canceled in Linear through the next save when its hold first met a push that Linear refused", async () => {
    const tasks = createInMemoryTaskRepository();
    const syncLogs = createInMemorySyncLogRepository();
    let version = Date.parse("2026-12-10T11:00:00.000Z");
    const versionAt = () => new Date((version += 1));
    const linear = createUuidLinearClient({}, { versionAt });
    const toLinear = syncTaskToLinear({ tasks, syncLogs, getLinear: () => linear.client });
    const created = await tasks.create({ tenantId: "tenant-a", projectId: "p", title: "Draft", description: "", status: "todo", assignee: null });
    await toLinear(created);
    const id = created.id;
    const issueId = (await tasks.getByTenantAndId("tenant-a", id))!.linearIssueId!;
    // AgencyOS: In Progress; Linear refuses that push, so it does not hold the Task's status.
    const updateIssue = linear.client.updateIssue;
    linear.client.updateIssue = async () => {
      linear.client.updateIssue = updateIssue;
      throw new LinearClientError("Linear request failed (400)", { status: 400, outcome: "not_performed" });
    };
    expect((await toLinear((await tasks.updateByTenantAndId("tenant-a", id, { status: "in_progress" }))!)).status).toBe("failed");
    // Someone cancels the issue in Linear.
    const canceledAt = versionAt();
    linear.issues.set(issueId, { ...linear.issues.get(issueId)!, status: null, updatedAt: canceledAt });
    // A push of the Task claims as the hold lands; Linear refuses it, and it finishes keeping nothing.
    const hold = tasks.holdTrackerStatus;
    vi.spyOn(tasks, "holdTrackerStatus").mockImplementationOnce(async (...args) => {
      await tasks.claimTrackerPush("tenant-a", id, "linearIssueId", { token: "refused", now: new Date() });
      const made = await hold(...args);
      await tasks.finishTrackerPush("tenant-a", id, "linearIssueId", "refused");
      return made;
    });
    const deliver = async () =>
      applyLinearIssueUpdate({
        event: linearIssueUpdateEventSchema.parse(
          issueUpdatePayload({
            issueId,
            title: "Draft",
            description: "",
            state: LINEAR_STATES.canceled,
            assignee: null,
            updatedFrom: { stateId: LINEAR_STATES.todo.id },
            updatedAt: canceledAt.toISOString(),
          }),
        ),
        task: (await tasks.getByTenantAndId("tenant-a", id))!,
        tasks,
        syncLogs,
        findUserId: async () => null,
      });

    // As the route does, a LinearPushUnderWayError is tried again.
    await expect(deliver()).rejects.toBeInstanceOf(LinearPushUnderWayError);
    const tried = await deliver();
    await toLinear((await tasks.updateByTenantAndId("tenant-a", id, { title: "Ship" }))!);

    expect(tried).toMatchObject({ outcome: "conflict", patch: {} });
    expect(linear.issues.get(issueId)).toMatchObject({ status: null, title: "Ship" });
  });
});

const KNOWN_LATER = "This Linear change is older than what AgencyOS already knows of the fields it changed, so the Task was left as it is.";
// A Canceled report older than a status AgencyOS knows from a later push or report.
const LATE_CANCEL = `${CANCELED_CONFLICT} AgencyOS already knows a later status of this issue, so it was not applied, and Linear may no longer hold that status.`;

const fieldVersions = async (tasks: TaskRepository, task: Task) =>
  (await tasks.getLinearReportState(task.tenantId, task.id, new Date()))?.fieldSeenAt;

/** Keeps `versions` for the fields they name, as a push does whose answer showed the issue holding the Task's value of them. */
const saveFieldVersions = async (tasks: TaskRepository, task: Task, versions: { status?: Date; assignee?: Date }) => {
  await tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", { token: "fields", now: new Date() });
  await tasks.finishTrackerPush(task.tenantId, task.id, "linearIssueId", "fields", undefined, undefined, versions);
};

const doneWithBob = {
  state: LINEAR_STATES.done,
  assignee: LINEAR_USERS.bob,
  updatedFrom: { stateId: LINEAR_STATES.todo.id, assigneeId: null },
};

describe("applyLinearIssueUpdate and Linear's version of each field", () => {
  it("leaves out a change to a field AgencyOS knows a later version of, and applies the change to the other field", async () => {
    const { tasks, syncLogs, task, apply } = await setup();
    await saveFieldVersions(tasks, task, { status: new Date(after(1)) });

    const result = await apply(doneWithBob);

    expect(result).toMatchObject({
      outcome: "success",
      patch: { assignee: "bob@agency.test" },
      message: "Applied Linear assignee to the Task.",
    });
    expect(await tasks.getByTenantAndId("tenant-a", task.id)).toMatchObject({ status: "todo", assignee: "bob@agency.test" });
    expect(await fieldVersions(tasks, task)).toEqual({ status: new Date(after(1)), assignee: PUSHED });
    expect(await syncLogs.listByTenant("tenant-a")).toHaveLength(1);
  });

  it("ignores at once, reading, asking and logging nothing more, a report each of whose changes AgencyOS knows a version of as late or later", async () => {
    const { tasks, syncLogs, task, apply, findUserId } = await setup();
    await saveFieldVersions(tasks, task, { status: PUSHED, assignee: new Date(after(1)) });
    await pushUnderWay(tasks, task);
    const stored = await tasks.getByTenantAndId("tenant-a", task.id);
    const spies = (["getLinearAssigneeMatch", "getStatusRevision", "holdTrackerStatus", "updateByTenantAndId"] as const).map(
      (method) => vi.spyOn(tasks, method),
    );

    const result = await apply(doneWithBob);

    expect(result).toEqual({ outcome: "ignored", taskId: task.id, patch: {}, rejectedFields: [], message: KNOWN_LATER });
    expect(await tasks.getByTenantAndId("tenant-a", task.id)).toEqual(stored);
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([]);
    expect(findUserId).not.toHaveBeenCalled();
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });

  it("logs a Canceled report older than a status AgencyOS knows as a conflict Linear may no longer hold, holding and applying nothing", async () => {
    const { tasks, syncLogs, task, apply } = await setup();
    await saveFieldVersions(tasks, task, { status: new Date(after(1)) });

    const result = await apply({ state: LINEAR_STATES.canceled, updatedFrom: { stateId: LINEAR_STATES.todo.id } });

    expect(result).toEqual({ outcome: "ignored", taskId: task.id, patch: {}, rejectedFields: [], message: KNOWN_LATER });
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([
      expect.objectContaining({
        outcome: "conflict",
        message: LATE_CANCEL,
        details: { identifier: "ENG-123", patch: {}, linearStateType: "canceled" },
      }),
    ]);
    expect((await tasks.getStatusRevision("tenant-a", task.id, "linearIssueId"))?.keptRevision).toBeNull();
    expect(await tasks.getByTenantAndId("tenant-a", task.id)).toEqual(task);
  });

  it("logs a Canceled report older than a status AgencyOS knows, and applies the assignee the same change moved", async () => {
    const { tasks, syncLogs, task, apply } = await setup();
    await saveFieldVersions(tasks, task, { status: new Date(after(1)) });

    const result = await apply(canceledWithBob);

    expect(result).toMatchObject({
      outcome: "conflict",
      patch: { assignee: "bob@agency.test" },
      message: `${LATE_CANCEL} Applied Linear assignee to the Task.`,
    });
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([expect.objectContaining({ outcome: "conflict", message: result.message })]);
    expect((await tasks.getStatusRevision("tenant-a", task.id, "linearIssueId"))?.keptRevision).toBeNull();
  });

  it.each([
    [
      "a status it applies",
      {},
      { state: LINEAR_STATES.done, updatedFrom: { stateId: LINEAR_STATES.todo.id } },
      { outcome: "success", task: { status: "done" } },
      { status: new Date(after(2)), assignee: null },
      { state: LINEAR_STATES.inProgress, updatedFrom: { stateId: LINEAR_STATES.todo.id } },
    ],
    [
      "a status the Task already holds",
      { status: "in_progress" as const },
      { state: LINEAR_STATES.inProgress, updatedFrom: { stateId: LINEAR_STATES.todo.id } },
      { outcome: "unchanged", task: { status: "in_progress" } },
      { status: new Date(after(2)), assignee: null },
      { state: LINEAR_STATES.done, updatedFrom: { stateId: LINEAR_STATES.todo.id } },
    ],
    [
      "an assignee the Task already holds by another name",
      { assignee: "jdoe" },
      assigned(LINEAR_USERS.alice),
      { outcome: "unchanged", task: { assignee: "jdoe" } },
      { status: null, assignee: new Date(after(2)) },
      assigned(LINEAR_USERS.bob),
    ],
  ] as const)(
    "keeps the report's version for %s, so an older report of that field is left out after it",
    async (_label, overrides, first, expected, versions, olderChange) => {
      const { tasks, syncLogs, task, apply } = await setup(overrides);

      const result = await apply({ ...first, updatedAt: after(2) });
      const kept = await fieldVersions(tasks, task);
      const stored = await tasks.getByTenantAndId("tenant-a", task.id);
      const older = await apply({ ...olderChange, updatedAt: after(1) });

      expect(result).toMatchObject({ outcome: expected.outcome });
      expect(stored).toMatchObject(expected.task);
      expect(kept).toEqual(versions);
      expect(older).toMatchObject({ outcome: "ignored", patch: {}, message: KNOWN_LATER });
      expect(await tasks.getByTenantAndId("tenant-a", task.id)).toEqual(stored);
      expect(await syncLogs.listByTenant("tenant-a")).toHaveLength(expected.outcome === "success" ? 1 : 0);
    },
  );

  it("keeps the version of an assignee AgencyOS could not check, so an older report of the assignee is left out", async () => {
    const { tasks, task, apply, findUserId } = await setup({ assignee: "jdoe" });
    findUserId.mockRejectedValueOnce(new LinearClientError("Linear request failed (400)", { status: 400 }));

    const result = await apply({ ...assigned(LINEAR_USERS.bob), updatedAt: after(2) });
    const older = await apply({ ...assigned(LINEAR_USERS.bob), createdAt: after(1), updatedAt: after(1) });

    expect(result).toMatchObject({ outcome: "conflict", patch: {} });
    expect(await fieldVersions(tasks, task)).toEqual({ status: null, assignee: new Date(after(2)) });
    expect(older).toMatchObject({ outcome: "ignored", message: KNOWN_LATER });
  });

  it("holds Canceled again on its own resend once its entry could not be written, and logs the conflict once", async () => {
    const { tasks, syncLogs, task, apply } = await setup();
    const failure = new Error("Synthetic storage failure");
    vi.spyOn(syncLogs, "append").mockRejectedValueOnce(failure);
    const change = { state: LINEAR_STATES.canceled, updatedFrom: { stateId: LINEAR_STATES.todo.id } };

    await expect(apply(change)).rejects.toBe(failure);
    const resent = await apply(change);

    expect(resent).toMatchObject({ outcome: "conflict", message: CANCELED_CONFLICT });
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([expect.objectContaining({ message: CANCELED_CONFLICT })]);
    expect(await fieldVersions(tasks, task)).toEqual({ status: PUSHED, assignee: null });
    expect(await statusMirrored(tasks, task, "linearIssueId")).toBe(true);
  });
});

describe("applyLinearIssueUpdate and the match the next push reads", () => {
  it("sends the assignee again when Linear's report of a later assignee was taken before the push that saved the match finished", async () => {
    const tasks = createInMemoryTaskRepository();
    const syncLogs = createInMemorySyncLogRepository();
    let version = Date.parse("2026-12-10T11:00:00.000Z");
    const versionAt = () => new Date((version += 1));
    const linear = createUuidLinearClient(
      { [LINEAR_USERS.alice.id]: [LINEAR_USERS.alice.email], [LINEAR_USERS.bob.id]: [LINEAR_USERS.bob.email] },
      { versionAt },
    );
    const toLinear = syncTaskToLinear({ tasks, syncLogs, getLinear: () => linear.client });
    const created = await tasks.create({ tenantId: "tenant-a", projectId: "p", title: "Draft", description: "", status: "todo", assignee: null });
    await toLinear(created);
    const id = created.id;
    const issueId = (await tasks.getByTenantAndId("tenant-a", id))!.linearIssueId!;
    const save = async (patch: TaskUpdateRecord) => (await tasks.updateByTenantAndId("tenant-a", id, patch))!;

    // AgencyOS: Alice. Linear carries out that push, and answers it only once the test lets it.
    const answer = gate();
    const updateIssue = linear.client.updateIssue;
    linear.client.updateIssue = async (issue, input) => {
      linear.client.updateIssue = updateIssue;
      const result = await updateIssue(issue, input);
      answer.entered();
      await answer.released;
      return result;
    };
    const pushing = toLinear(await save({ assignee: LINEAR_USERS.alice.email }));
    await answer.reached;
    // AgencyOS: no one, a save that gives way. Someone clears the assignee in Linear too; its report finds the Task
    // already holding no one.
    expect((await toLinear(await save({ assignee: null }))).status).toBe("superseded");
    const cleared = versionAt();
    linear.issues.set(issueId, { ...linear.issues.get(issueId)!, assignee: null, updatedAt: cleared });
    const report = await applyLinearIssueUpdate({
      event: linearIssueUpdateEventSchema.parse(
        issueUpdatePayload({
          issueId,
          title: "Draft",
          description: "",
          state: LINEAR_STATES.todo,
          assignee: null,
          updatedFrom: { assigneeId: LINEAR_USERS.alice.id },
          updatedAt: cleared.toISOString(),
        }),
      ),
      task: (await tasks.getByTenantAndId("tenant-a", id))!,
      tasks,
      syncLogs,
      findUserId: async () => null,
    });
    // Monday.com sets Alice on the Task again before the push of Alice finishes.
    await save({ assignee: LINEAR_USERS.alice.email });
    answer.open();
    await pushing;

    expect(report).toMatchObject({ outcome: "unchanged" });
    expect(await tasks.getByTenantAndId("tenant-a", id)).toMatchObject({ assignee: LINEAR_USERS.alice.email });
    expect(linear.issues.get(issueId)).toMatchObject({ assignee: LINEAR_USERS.alice.email });
  });

  /** What the next claim of a push to Linear says Linear holds of the Task's assignee. */
  const nextClaim = async (tasks: TaskRepository, task: Task) => {
    const claimed = await tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", { token: "next", now: new Date() });
    return claimed?.assigneeMirrored;
  };
  const BOB_MATCH = { name: "bob@agency.test", userId: LINEAR_USERS.bob.id };
  const refused = new LinearClientError("Linear request failed (400)", { status: 400 });

  it.each([
    ["the Task already holds", "alice@agency.test", "unchanged", after(1), false],
    ["the Task already holds, in a report without a version", "alice@agency.test", "unchanged", undefined, false],
    ["the Task holds by another name", "jdoe", "unchanged", after(1), false],
    ["AgencyOS could not check", "jdoe", "conflict", after(1), true],
  ] as const)(
    "forgets a match saved for another user on a report of an assignee %s, so a return to the pushed name is sent again",
    async (_label, assignee, outcome, updatedAt, checkRefused) => {
      const { tasks, task, findUserId } = await setup({ assignee });
      // The last push sent Bob; the Task was saved with another assignee since, and Linear reports Alice.
      await savePushedMatch(tasks, task, BOB_MATCH);
      if (checkRefused) findUserId.mockRejectedValueOnce(refused);
      const change = assigned(LINEAR_USERS.alice);
      const event =
        updatedAt === undefined ? withoutVersion(change) : linearIssueUpdateEventSchema.parse(issueUpdatePayload({ ...change, updatedAt }));

      const result = await applyLinearIssueUpdate({ event, task, tasks, syncLogs: createInMemorySyncLogRepository(), findUserId });
      await tasks.updateByTenantAndId("tenant-a", task.id, { assignee: "bob@agency.test" });

      expect(result).toMatchObject({ outcome, patch: {} });
      expect(await tasks.getLinearAssigneeMatch("tenant-a", task.id)).toBeNull();
      expect(await nextClaim(tasks, task)).toBeNull();
    },
  );

  /** Saves `match` as a push of Bob does whose answer, at `at`, showed the issue assigned to him. */
  const pushedBob = async (tasks: TaskRepository, task: Task, at: Date) => {
    await tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", { token: "bob", now: new Date() });
    await tasks.finishTrackerPush(task.tenantId, task.id, "linearIssueId", "bob", BOB_MATCH, undefined, { assignee: at });
  };

  it.each([
    ["a report of the status alone", { state: LINEAR_STATES.done, updatedFrom: { stateId: LINEAR_STATES.todo.id } }],
    ["a report of an assignee left out as older", assigned(LINEAR_USERS.alice)],
  ] as const)("keeps the match, and the next push leaves the assignee out, through %s", async (_label, change) => {
    const { tasks, task, apply } = await setup({ assignee: "bob@agency.test" });
    await pushedBob(tasks, task, new Date(after(2)));

    await apply({ ...change, updatedAt: after(1) });

    expect(await tasks.getLinearAssigneeMatch("tenant-a", task.id)).toEqual(BOB_MATCH);
    expect(await nextClaim(tasks, task)).toEqual(BOB_MATCH);
  });

  it("keeps the match through a later report naming the user it names, so Linear's echo needs no lookup, but the next push sends the assignee", async () => {
    const { tasks, task, apply, findUserId } = await setup({ assignee: "jdoe" });
    await pushedBob(tasks, task, new Date(after(1)));
    findUserId.mockRejectedValueOnce(refused);

    const result = await apply({ ...assigned(LINEAR_USERS.bob), updatedAt: after(2) });
    await tasks.updateByTenantAndId("tenant-a", task.id, { assignee: "bob@agency.test" });

    expect(result).toMatchObject({ outcome: "conflict" });
    expect(await tasks.getLinearAssigneeMatch("tenant-a", task.id)).toEqual(BOB_MATCH);
    expect(await nextClaim(tasks, task)).toBeNull();
  });
});
