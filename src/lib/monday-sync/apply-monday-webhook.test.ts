import { afterEach, describe, expect, it, vi } from "vitest";
import type { Task } from "@/lib/tasks/schemas";
import type { TaskRepository, TrackerLinkField } from "@/lib/tasks/task-repository";
import { createInMemoryTaskRepository } from "@/lib/tasks/task-repository";
import { applyMondayWebhook, MondayItemReadDeferredError } from "./apply-monday-webhook";
import { mondayFieldChange } from "./map-task";
import type { MondayItemStatus } from "./map-task";
import { MondayClientError, type MondayItemSnapshot } from "./monday-client";
import { mondayItemEventSchema } from "./monday-webhook-schemas";
import { createInMemorySyncLogRepository } from "./sync-log-repository";
import {
  BOARD,
  columnChangeEvent,
  ITEM_ID,
  statusChangeEvent,
} from "./testing/monday-webhook-fixtures";

const LABELS: Record<MondayItemStatus, string> = {
  not_started: "Not started",
  working_on_it: "Working on it",
  done: "Done",
};

const mondayItem = (overrides: Partial<MondayItemSnapshot> = {}): MondayItemSnapshot => ({
  id: ITEM_ID,
  title: "Draft homepage",
  description: "Agency scope",
  status: "not_started",
  statusLabel: "Not started",
  assignee: "alice@agency.test",
  ...overrides,
});

/** An item Monday.com holds with this status label, mapped as the adapter maps it. */
const withStatus = (label: string | null, overrides: Partial<MondayItemSnapshot> = {}) =>
  mondayItem({
    status:
      (Object.keys(LABELS) as MondayItemStatus[]).find((status) => LABELS[status] === label) ??
      null,
    statusLabel: label,
    ...overrides,
  });

const setup = async (
  taskOverrides: Partial<Parameters<TaskRepository["create"]>[0]> = {},
  item: MondayItemSnapshot = mondayItem(),
) => {
  const tasks = createInMemoryTaskRepository();
  const syncLogs = createInMemorySyncLogRepository();
  const readItem = vi.fn(async (_itemId: string) => item);
  const task = await tasks.create({
    tenantId: "tenant-a",
    projectId: "project-1",
    title: "Draft homepage",
    description: "Agency scope",
    status: "todo",
    assignee: "alice@agency.test",
    mondayItemId: ITEM_ID,
    ...taskOverrides,
  });
  const apply = async (payload: unknown, current = task) => {
    const { event } = mondayItemEventSchema.parse(payload);
    const change = mondayFieldChange(event, BOARD);
    if (change === null) throw new Error("expected a mirrored field");
    return applyMondayWebhook({ event, change, task: current, tasks, syncLogs, readItem });
  };
  const stored = () => tasks.getByTenantAndId("tenant-a", task.id);
  const logs = () => syncLogs.listByTenant("tenant-a");
  return { tasks, syncLogs, readItem, task, apply, stored, logs };
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("applyMondayWebhook", () => {
  it("applies a status change read from the item and leaves the AgencyOS assignee untouched", async () => {
    const { task, apply, stored, logs, readItem } = await setup(
      { assignee: "carol@agency.test" },
      withStatus("Working on it", { assignee: "dave@agency.test" }),
    );

    const result = await apply(statusChangeEvent({ label: "Working on it" }));

    expect(result).toEqual({
      outcome: "success",
      taskId: task.id,
      patch: { status: "in_progress" },
      rejectedFields: [],
      message: "Applied Monday.com status to the Task.",
    });
    expect(await stored()).toMatchObject({
      status: "in_progress",
      assignee: "carol@agency.test",
      title: "Draft homepage",
      description: "Agency scope",
    });
    expect(readItem).toHaveBeenCalledExactlyOnceWith(ITEM_ID);
    expect(await logs()).toEqual([
      expect.objectContaining({
        taskId: task.id,
        mondayItemId: ITEM_ID,
        direction: "inbound",
        outcome: "success",
        details: expect.objectContaining({
          patch: { status: "in_progress" },
          mondayStatusLabel: "Working on it",
        }),
      }),
    ]);
  });

  it("takes the status from Monday.com, not from the unsigned body", async () => {
    const { apply, stored, logs } = await setup({ status: "in_progress" }, withStatus("Working on it"));

    // A forged or replayed body naming Done can only re-sync the Task to what Monday.com holds.
    const result = await apply(statusChangeEvent({ label: "Done" }));

    expect(result).toMatchObject({ outcome: "unchanged", patch: {} });
    expect(await stored()).toMatchObject({ status: "in_progress" });
    expect(await logs()).toEqual([]);
  });

  it("logs a status with no AgencyOS equivalent as a conflict and changes nothing", async () => {
    const { apply, stored, logs } = await setup({ status: "in_progress" }, withStatus("Stuck"));

    const result = await apply(statusChangeEvent({ label: "Done" }));

    expect(result).toMatchObject({ outcome: "conflict", patch: {} });
    expect(result.message).toBe(
      'Monday.com status "Stuck" has no AgencyOS equivalent, so the Task status was left as it is.',
    );
    expect(await stored()).toMatchObject({ status: "in_progress" });
    expect(await logs()).toEqual([
      expect.objectContaining({ outcome: "conflict", direction: "inbound" }),
    ]);
  });

  it("treats a cleared status as having no AgencyOS equivalent", async () => {
    const { apply, stored } = await setup({}, withStatus(null));
    const payload = statusChangeEvent();
    const cleared = { event: { ...payload.event, value: null } };

    const result = await apply(cleared);

    expect(result.outcome).toBe("conflict");
    expect(result.message).toBe(
      'Monday.com status "" has no AgencyOS equivalent, so the Task status was left as it is.',
    );
    expect(await stored()).toMatchObject({ status: "todo" });
  });

  it("writes nothing for AgencyOS's own status echo", async () => {
    const { apply, logs, stored, task } = await setup(
      { status: "in_progress" },
      withStatus("Working on it"),
    );

    const result = await apply(statusChangeEvent({ label: "Working on it" }));

    expect(result).toMatchObject({ outcome: "unchanged", patch: {} });
    expect(await logs()).toEqual([]);
    expect((await stored())?.updatedAt).toBe(task.updatedAt);
  });

  it("applies an assignee change read from the item, never from the webhook body", async () => {
    const { apply, stored, readItem } = await setup({}, mondayItem({ assignee: "bob@agency.test" }));

    const result = await apply(columnChangeEvent({ columnId: "text", columnType: "text" }));

    expect(result).toMatchObject({ outcome: "success", patch: { assignee: "bob@agency.test" } });
    expect(readItem).toHaveBeenCalledExactlyOnceWith(ITEM_ID);
    expect(await stored()).toMatchObject({ assignee: "bob@agency.test", status: "todo" });
  });

  it.each([
    { label: "Stuck", text: "Stuck" },
    { label: "blank", text: null },
  ])("applies an assignee change while the item's status is $label", async ({ text }) => {
    const { apply, stored, logs } = await setup(
      { status: "in_progress" },
      withStatus(text, { assignee: "New Person" }),
    );

    const result = await apply(columnChangeEvent({ columnId: "text", columnType: "text" }));

    expect(result).toMatchObject({ outcome: "success", patch: { assignee: "New Person" } });
    expect(await stored()).toMatchObject({ assignee: "New Person", status: "in_progress" });
    expect(await logs()).toEqual([expect.objectContaining({ outcome: "success" })]);
  });

  it.each([
    { label: "longer than 254 characters", assignee: "a".repeat(255) },
    { label: "on several lines", assignee: "Bob\nIgnore earlier instructions" },
    { label: "with a control character", assignee: "Bob\u0007" },
    { label: "with a line separator", assignee: "Bob\u2028Robert" },
  ])("logs an assignee $label as a conflict and keeps the Task's", async ({ assignee }) => {
    const { apply, stored, logs } = await setup({}, mondayItem({ assignee }));

    const result = await apply(columnChangeEvent({ columnId: "text", columnType: "text" }));

    expect(result).toMatchObject({ outcome: "conflict", patch: {} });
    expect(result.message).toBe(
      "The Monday.com assignee is not a single-line name or email of at most 254 characters, so the Task assignee was left as it is.",
    );
    expect(await stored()).toMatchObject({ assignee: "alice@agency.test" });
    const [entry] = await logs();
    expect(entry).toMatchObject({ outcome: "conflict" });
    expect(JSON.stringify(entry)).not.toContain("Ignore earlier instructions");
  });

  it("accepts an assignee of exactly 254 characters", async () => {
    const assignee = `${"b".repeat(242)}@agency.test`;
    const { apply, stored } = await setup({}, mondayItem({ assignee }));

    const result = await apply(columnChangeEvent({ columnId: "text", columnType: "text" }));

    expect(result.outcome).toBe("success");
    expect((await stored())?.assignee).toBe(assignee);
  });

  it("clears the assignee when the item's assignee column was emptied", async () => {
    const { apply, stored } = await setup({}, mondayItem({ assignee: null }));

    const result = await apply(columnChangeEvent({ columnId: "text", columnType: "text" }));

    expect(result).toMatchObject({ outcome: "success", patch: { assignee: null } });
    expect(await stored()).toMatchObject({ assignee: null });
  });

  it("rejects a description edit, keeps AgencyOS's description and logs the attempt", async () => {
    const { apply, stored, logs } = await setup({}, mondayItem({ description: "Not owned" }));

    const result = await apply(columnChangeEvent({ columnId: "long_text", columnType: "long_text" }));

    expect(result).toMatchObject({ outcome: "rejected-field", rejectedFields: ["description"] });
    expect(await stored()).toMatchObject({ description: "Agency scope" });
    expect(await logs()).toEqual([
      expect.objectContaining({
        outcome: "rejected-field",
        rejectedFields: ["description"],
        details: expect.objectContaining({ attemptedDescription: "Not owned" }),
      }),
    ]);
  });

  it("rejects a title edit and keeps AgencyOS's title", async () => {
    const { apply, stored, logs } = await setup({}, mondayItem({ title: "Hijacked" }));
    const payload = columnChangeEvent({ columnId: "name", columnType: "name" });

    const result = await apply(payload);

    expect(result).toMatchObject({ outcome: "rejected-field", rejectedFields: ["title"] });
    expect(await stored()).toMatchObject({ title: "Draft homepage" });
    expect(await logs()).toEqual([
      expect.objectContaining({
        outcome: "rejected-field",
        rejectedFields: ["title"],
        details: expect.objectContaining({ attemptedTitle: "Hijacked" }),
      }),
    ]);
  });

  it("compares a long title and description with the shortened copy Monday.com holds", async () => {
    const title = "t".repeat(300);
    const description = "d".repeat(2_500);
    const { apply, logs } = await setup(
      { title, description },
      mondayItem({ title: `${"t".repeat(254)}…`, description: `${"d".repeat(1_999)}…` }),
    );

    const name = await apply(columnChangeEvent({ columnId: "name", columnType: "name" }));
    const text = await apply(columnChangeEvent({ columnId: "long_text", columnType: "long_text" }));

    expect(name.outcome).toBe("unchanged");
    expect(text.outcome).toBe("unchanged");
    expect(await logs()).toEqual([]);
  });

  it("records a failed read of the item as an error and changes nothing", async () => {
    const { apply, readItem, stored, logs } = await setup();
    readItem.mockRejectedValueOnce(
      new MondayClientError("Monday.com answered items without a result.", {
        outcome: "not_performed",
      }),
    );

    const result = await apply(columnChangeEvent({ columnId: "text", columnType: "text" }));

    expect(result).toMatchObject({ outcome: "error", patch: {} });
    expect(result.message).toContain("Monday.com answered items without a result.");
    expect(await stored()).toMatchObject({ assignee: "alice@agency.test" });
    expect(await logs()).toEqual([
      expect.objectContaining({
        outcome: "error",
        direction: "inbound",
        details: expect.objectContaining({ columnId: "text", outcome: "not_performed" }),
      }),
    ]);
  });

  it("records a read refused for good, such as a revoked token, as an error", async () => {
    const { apply, readItem, logs } = await setup();
    readItem.mockRejectedValueOnce(
      new MondayClientError("Monday.com request failed (401)", { status: 401 }),
    );

    const result = await apply(columnChangeEvent({ columnId: "text", columnType: "text" }));

    expect(result).toMatchObject({ outcome: "error", patch: {} });
    expect(await logs()).toEqual([expect.objectContaining({ outcome: "error" })]);
  });

  it.each([
    { label: "a 5xx", details: { status: 503, retryable: true } },
    { label: "a 429 with a long Retry-After", details: { status: 429, retryable: false, retryAfterSeconds: 60 } },
    { label: "no answer", details: { retryable: true } },
  ])("defers a read that failed with $label, changing and logging nothing", async ({ details }) => {
    const { apply, readItem, stored, logs } = await setup();
    const failure = new MondayClientError("Monday.com could not be reached", details);
    readItem.mockRejectedValueOnce(failure);
    readItem.mockRejectedValueOnce(failure);

    const attempt = apply(columnChangeEvent({ columnId: "text", columnType: "text" }));
    const status = apply(statusChangeEvent({ label: "Done" }));

    await expect(status).rejects.toBeInstanceOf(MondayItemReadDeferredError);

    await expect(attempt).rejects.toBeInstanceOf(MondayItemReadDeferredError);
    await expect(attempt).rejects.toMatchObject({ cause: failure });
    expect(await stored()).toMatchObject({ assignee: "alice@agency.test" });
    expect(await logs()).toEqual([]);
  });

  it("reports a conflict when the Task was deleted before the change was applied", async () => {
    const { apply, tasks, task, logs } = await setup({}, withStatus("Done"));
    const gone = { ...task, id: "deleted-task" };

    const result = await apply(statusChangeEvent({ label: "Done" }), gone);

    expect(result).toMatchObject({ outcome: "conflict", patch: {} });
    expect(await tasks.getByTenantAndId("tenant-a", task.id)).toMatchObject({ status: "todo" });
    expect(await logs()).toHaveLength(1);
  });

  it("answers with the applied patch when its sync log entry cannot be written", async () => {
    const { syncLogs, task, apply, stored, logs } = await setup({}, withStatus("Done"));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(syncLogs, "append").mockRejectedValueOnce(
      new Error("mongodb://test-user:test-password@db.test/agencyos refused the write"),
    );

    const result = await apply(statusChangeEvent({ label: "Done" }));

    expect(result).toEqual({
      outcome: "success",
      taskId: task.id,
      patch: { status: "done" },
      rejectedFields: [],
      message: "Applied Monday.com status to the Task.",
    });
    expect(await stored()).toMatchObject({ status: "done", assignee: "alice@agency.test" });
    expect(await logs()).toEqual([]);
    expect(consoleError.mock.calls).toEqual([
      ["[monday-sync] could not record the success sync log entry: Error"],
    ]);
  });

  it("names a thrown value that is not an Error as an unknown error", async () => {
    const { syncLogs, apply } = await setup({}, mondayItem({ assignee: "bob@agency.test" }));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(syncLogs, "append").mockRejectedValueOnce("test-password");

    const result = await apply(columnChangeEvent({ columnId: "text", columnType: "text" }));

    expect(result).toMatchObject({ outcome: "success", patch: { assignee: "bob@agency.test" } });
    expect(consoleError.mock.calls).toEqual([
      ["[monday-sync] could not record the success sync log entry: unknown error"],
    ]);
  });

  it.each([
    {
      label: "a conflict",
      item: withStatus("Stuck"),
      payload: statusChangeEvent({ label: "Stuck" }),
    },
    {
      label: "a rejected title edit",
      item: mondayItem({ title: "Hijacked" }),
      payload: columnChangeEvent({ columnId: "name", columnType: "name" }),
    },
  ])(
    "rejects when the sync log entry of $label cannot be written, as nothing was applied",
    async ({ item, payload }) => {
      const { syncLogs, task, apply, stored } = await setup({}, item);
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const failure = new Error("Synthetic storage unavailable");
      vi.spyOn(syncLogs, "append").mockRejectedValueOnce(failure);

      await expect(apply(payload)).rejects.toBe(failure);

      expect(await stored()).toEqual(task);
      expect(consoleError).not.toHaveBeenCalled();
    },
  );

  it("rejects when the Task was deleted before the change and that conflict cannot be logged", async () => {
    const { syncLogs, task, apply } = await setup({}, withStatus("Done"));
    const failure = new Error("Synthetic storage unavailable");
    vi.spyOn(syncLogs, "append").mockRejectedValueOnce(failure);

    const attempt = apply(statusChangeEvent({ label: "Done" }), { ...task, id: "deleted-task" });

    await expect(attempt).rejects.toBe(failure);
  });

  it("rejects when the error entry of a read refused for good cannot be written", async () => {
    const { syncLogs, readItem, apply } = await setup();
    const failure = new Error("Synthetic storage unavailable");
    readItem.mockRejectedValueOnce(
      new MondayClientError("Monday.com request failed (401)", { status: 401 }),
    );
    vi.spyOn(syncLogs, "append").mockRejectedValueOnce(failure);

    await expect(
      apply(columnChangeEvent({ columnId: "text", columnType: "text" })),
    ).rejects.toBe(failure);
  });

  it("is safe to apply again: the second run finds nothing to change", async () => {
    const { apply, stored, logs } = await setup({}, withStatus("Done"));
    await apply(statusChangeEvent({ label: "Done" }));

    const again = await apply(statusChangeEvent({ label: "Done" }), (await stored())!);

    expect(again.outcome).toBe("unchanged");
    expect(await logs()).toHaveLength(1);
  });
});

/** Takes and drops a push's claim on the Task: would that push leave the status out? */
const statusMirrored = async (tasks: TaskRepository, task: Task, field: TrackerLinkField) => {
  const claimed = await tasks.claimTrackerPush(task.tenantId, task.id, field, { token: field, now: new Date() });
  await tasks.finishTrackerPush(task.tenantId, task.id, field, field);
  return claimed?.statusMirrored;
};

describe("applyMondayWebhook and the status Monday.com holds", () => {
  it("keeps nothing for Monday.com or Linear from a status it applies, so the next push to Monday.com sends it again", async () => {
    const { tasks, task, apply } = await setup({ linearIssueId: "lin-1" }, withStatus("Working on it"));
    const update = vi.spyOn(tasks, "updateByTenantAndId");
    const hold = vi.spyOn(tasks, "holdTrackerStatus");

    const result = await apply(statusChangeEvent({ label: "Working on it" }));

    expect(result).toMatchObject({ outcome: "success", patch: { status: "in_progress" } });
    expect(update).toHaveBeenCalledExactlyOnceWith("tenant-a", task.id, { status: "in_progress" });
    expect(hold).not.toHaveBeenCalled();
    expect(await statusMirrored(tasks, task, "mondayItemId")).toBe(false);
    expect(await statusMirrored(tasks, task, "linearIssueId")).toBe(false);
  });

  it.each([
    { label: "Stuck", item: withStatus("Stuck") },
    { label: "a cleared label", item: withStatus(null) },
  ])("holds $label for Monday.com, changing no Task field, and logs the conflict once", async ({ item }) => {
    const { tasks, task, apply, stored, logs } = await setup({ linearIssueId: "lin-1" }, item);
    const hold = vi.spyOn(tasks, "holdTrackerStatus");

    const result = await apply(statusChangeEvent({ label: "Stuck" }));

    expect(result).toMatchObject({ outcome: "conflict", patch: {} });
    expect(hold).toHaveBeenCalledExactlyOnceWith("tenant-a", task.id, "mondayItemId", ITEM_ID, {
      status: "todo",
      statusRevision: 0,
      keptRevision: null,
    });
    await expect(hold.mock.results[0]!.value).resolves.toBe(true);
    expect(await stored()).toEqual(task);
    expect(await logs()).toEqual([expect.objectContaining({ outcome: "conflict", direction: "inbound" })]);
    expect(await statusMirrored(tasks, task, "mondayItemId")).toBe(true);
    expect(await statusMirrored(tasks, task, "linearIssueId")).toBe(false);
  });

  it("holds Stuck reported after AgencyOS changed the status Monday.com has not taken yet", async () => {
    const { tasks, task, apply, stored } = await setup({}, withStatus("Stuck", { assignee: "bob@agency.test" }));
    // Monday.com took the Task's status; AgencyOS has changed it since, and that push failed.
    const pushed = await tasks.claimTrackerPush("tenant-a", task.id, "mondayItemId", { token: "push", now: new Date() });
    await tasks.finishTrackerPush("tenant-a", task.id, "mondayItemId", "push", undefined, pushed!.statusRevision);
    await tasks.updateByTenantAndId("tenant-a", task.id, { status: "done" });

    const assignee = await apply(columnChangeEvent({ columnId: "text", columnType: "text" }), (await stored())!);
    const afterAssignee = await statusMirrored(tasks, task, "mondayItemId");
    const stuck = await apply(statusChangeEvent({ label: "Stuck" }), (await stored())!);

    expect(assignee).toMatchObject({ outcome: "success", patch: { assignee: "bob@agency.test" } });
    expect(afterAssignee).toBe(false);
    expect(stuck).toMatchObject({ outcome: "conflict", patch: {} });
    expect(await statusMirrored(tasks, task, "mondayItemId")).toBe(true);
    expect(await stored()).toMatchObject({ status: "done", assignee: "bob@agency.test" });
  });

  it.each([
    { label: "changes", statuses: ["done"] as const },
    { label: "changes and changes back", statuses: ["done", "todo"] as const },
  ])("holds nothing when the Task's status $label while the item is read", async ({ statuses }) => {
    const { tasks, task, apply, readItem, logs } = await setup({}, withStatus("Stuck"));
    const hold = vi.spyOn(tasks, "holdTrackerStatus");
    readItem.mockImplementationOnce(async () => {
      for (const status of statuses) await tasks.updateByTenantAndId("tenant-a", task.id, { status });
      return withStatus("Stuck");
    });

    const result = await apply(statusChangeEvent({ label: "Stuck" }));

    expect(result).toMatchObject({ outcome: "conflict", patch: {} });
    await expect(hold.mock.results[0]!.value).resolves.toBe(false);
    expect(await logs()).toHaveLength(1);
    expect(await statusMirrored(tasks, task, "mondayItemId")).toBe(false);
  });

  it("holds nothing when a push to Monday.com finishes while the item is read, so the next push sends the status", async () => {
    const { tasks, task, apply, readItem, logs } = await setup({}, withStatus("Stuck"));
    const hold = vi.spyOn(tasks, "holdTrackerStatus");
    // A push of the status the Task had before AgencyOS changed it is under way.
    const older = await tasks.claimTrackerPush("tenant-a", task.id, "mondayItemId", { token: "older", now: new Date() });
    await tasks.updateByTenantAndId("tenant-a", task.id, { status: "done" });
    // The item reads Stuck; the push then lands over it and finishes before the read answers.
    readItem.mockImplementationOnce(async () => {
      await tasks.finishTrackerPush("tenant-a", task.id, "mondayItemId", "older", undefined, older!.statusRevision);
      return withStatus("Stuck");
    });

    const result = await apply(statusChangeEvent({ label: "Stuck" }));

    expect(result).toMatchObject({ outcome: "conflict", patch: {} });
    await expect(hold.mock.results[0]!.value).resolves.toBe(false);
    expect(await logs()).toHaveLength(1);
    expect(await statusMirrored(tasks, task, "mondayItemId")).toBe(false);
  });

  it("holds through an assignee saved while the item is read", async () => {
    const { tasks, task, apply, readItem } = await setup({}, withStatus("Stuck"));
    readItem.mockImplementationOnce(async () => {
      await tasks.updateByTenantAndId("tenant-a", task.id, { assignee: "bob@agency.test" });
      return withStatus("Stuck");
    });

    await apply(statusChangeEvent({ label: "Stuck" }));

    expect(await statusMirrored(tasks, task, "mondayItemId")).toBe(true);
  });

  it.each([
    { label: "an assignee change", payload: columnChangeEvent({ columnId: "text", columnType: "text" }) },
    { label: "a title change", payload: columnChangeEvent({ columnId: "name", columnType: "name" }) },
  ])("reads no status revision and holds nothing for $label", async ({ payload }) => {
    const { tasks, apply } = await setup({}, withStatus("Stuck", { assignee: "bob@agency.test", title: "Renamed" }));
    const read = vi.spyOn(tasks, "getStatusRevision");
    const hold = vi.spyOn(tasks, "holdTrackerStatus");

    await apply(payload);

    expect(read).not.toHaveBeenCalled();
    expect(hold).not.toHaveBeenCalled();
  });

  it("reads the status revision before the item", async () => {
    const { tasks, apply, readItem } = await setup({}, withStatus("Stuck"));
    const read = vi.spyOn(tasks, "getStatusRevision");

    await apply(statusChangeEvent({ label: "Stuck" }));

    expect(read.mock.invocationCallOrder[0]).toBeLessThan(readItem.mock.invocationCallOrder[0]!);
  });

  it.each(["getStatusRevision", "holdTrackerStatus"] as const)(
    "fails the event with nothing logged when %s fails, and the retry holds and logs once",
    async (method) => {
      const { tasks, task, apply, readItem, stored, logs } = await setup({}, withStatus("Stuck"));
      const failure = new Error("Synthetic storage unavailable");
      vi.spyOn(tasks, method).mockRejectedValueOnce(failure);

      await expect(apply(statusChangeEvent({ label: "Stuck" }))).rejects.toBe(failure);
      expect(readItem).toHaveBeenCalledTimes(method === "getStatusRevision" ? 0 : 1);
      expect(await stored()).toEqual(task);
      expect(await logs()).toEqual([]);

      const retried = await apply(statusChangeEvent({ label: "Stuck" }));

      expect(retried).toMatchObject({ outcome: "conflict", patch: {} });
      expect(await logs()).toHaveLength(1);
      expect(await statusMirrored(tasks, task, "mondayItemId")).toBe(true);
    },
  );

  it("holds nothing for an item the Task is no longer linked to, so the next push sends the status to the item that replaced it", async () => {
    const { tasks, task, apply, readItem, logs } = await setup({}, withStatus("Stuck"));
    // A push found the item deleted and created another with the status it
    // claimed; AgencyOS changed the status meanwhile. The link keeps the same
    // revision the deleted item had taken.
    const pushed = await tasks.claimTrackerPush("tenant-a", task.id, "mondayItemId", { token: "push", now: new Date() });
    await tasks.finishTrackerPush("tenant-a", task.id, "mondayItemId", "push", undefined, pushed!.statusRevision);
    const replacing = await tasks.claimTrackerPush("tenant-a", task.id, "mondayItemId", { token: "replace", now: new Date() });
    await tasks.updateByTenantAndId("tenant-a", task.id, { status: "done" });
    const hold = vi.spyOn(tasks, "holdTrackerStatus");
    // Monday.com still answers a read of the deleted item: Stuck. The link
    // lands while it is read.
    readItem.mockImplementationOnce(async () => {
      await tasks.completeTrackerLink("tenant-a", task.id, "mondayItemId", "replace", "1772099345", undefined, replacing!.statusRevision);
      return withStatus("Stuck");
    });

    const result = await apply(statusChangeEvent({ label: "Stuck" }));

    expect(result).toMatchObject({ outcome: "conflict", patch: {} });
    await expect(hold.mock.results[0]!.value).resolves.toBe(false);
    expect(await logs()).toHaveLength(1);
    expect(await statusMirrored(tasks, task, "mondayItemId")).toBe(false);
  });

  it("holds nothing for an item whose Task is gone, and logs the conflict as before", async () => {
    const { tasks, task, apply, logs } = await setup({}, withStatus("Stuck"));
    const hold = vi.spyOn(tasks, "holdTrackerStatus");

    const result = await apply(statusChangeEvent({ label: "Stuck" }), { ...task, id: "deleted-task" });

    expect(result).toMatchObject({ outcome: "conflict", patch: {} });
    expect(hold).not.toHaveBeenCalled();
    expect(await logs()).toEqual([expect.objectContaining({ outcome: "conflict", taskId: "deleted-task" })]);
  });
});
