import { describe, expect, it, vi } from "vitest";
import type { TaskRepository } from "@/lib/tasks/task-repository";
import { createInMemoryTaskRepository } from "@/lib/tasks/task-repository";
import { applyMondayWebhook, MondayItemReadDeferredError } from "./apply-monday-webhook";
import { mondayFieldChange } from "./map-task";
import { MondayClientError, type MondayItem } from "./monday-client";
import { mondayItemEventSchema } from "./monday-webhook-schemas";
import { createInMemorySyncLogRepository } from "./sync-log-repository";
import {
  BOARD,
  columnChangeEvent,
  ITEM_ID,
  statusChangeEvent,
} from "./testing/monday-webhook-fixtures";

const mondayItem = (overrides: Partial<MondayItem> = {}): MondayItem => ({
  id: ITEM_ID,
  title: "Draft homepage",
  description: "Agency scope",
  status: "not_started",
  assignee: "alice@agency.test",
  ...overrides,
});

const setup = async (
  taskOverrides: Partial<Parameters<TaskRepository["create"]>[0]> = {},
  item: MondayItem = mondayItem(),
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
    return applyMondayWebhook({ event, change, task: current, board: BOARD, tasks, syncLogs, readItem });
  };
  const stored = () => tasks.getByTenantAndId("tenant-a", task.id);
  const logs = () => syncLogs.listByTenant("tenant-a");
  return { tasks, syncLogs, readItem, task, apply, stored, logs };
};

describe("applyMondayWebhook", () => {
  it("applies a status-only change and leaves the AgencyOS assignee untouched", async () => {
    const { task, apply, stored, logs, readItem } = await setup({ assignee: "carol@agency.test" });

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
    expect(readItem).not.toHaveBeenCalled();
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

  it("logs a status with no AgencyOS equivalent as a conflict and changes nothing", async () => {
    const { apply, stored, logs } = await setup({ status: "in_progress" });

    const result = await apply(statusChangeEvent({ label: "Stuck" }));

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
    const { apply, stored } = await setup();
    const payload = statusChangeEvent();
    const cleared = { event: { ...payload.event, value: null } };

    expect((await apply(cleared)).outcome).toBe("conflict");
    expect(await stored()).toMatchObject({ status: "todo" });
  });

  it("writes nothing for AgencyOS's own status echo", async () => {
    const { apply, logs, stored, task } = await setup({ status: "in_progress" });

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

    const attempt = apply(columnChangeEvent({ columnId: "text", columnType: "text" }));

    await expect(attempt).rejects.toBeInstanceOf(MondayItemReadDeferredError);
    await expect(attempt).rejects.toMatchObject({ cause: failure });
    expect(await stored()).toMatchObject({ assignee: "alice@agency.test" });
    expect(await logs()).toEqual([]);
  });

  it("reports a conflict when the Task was deleted before the change was applied", async () => {
    const { apply, tasks, task, logs } = await setup();
    const gone = { ...task, id: "deleted-task" };

    const result = await apply(statusChangeEvent({ label: "Done" }), gone);

    expect(result).toMatchObject({ outcome: "conflict", patch: {} });
    expect(await tasks.getByTenantAndId("tenant-a", task.id)).toMatchObject({ status: "todo" });
    expect(await logs()).toHaveLength(1);
  });

  it("is safe to apply again: the second run finds nothing to change", async () => {
    const { apply, stored, logs } = await setup();
    await apply(statusChangeEvent({ label: "Done" }));

    const again = await apply(statusChangeEvent({ label: "Done" }), (await stored())!);

    expect(again.outcome).toBe("unchanged");
    expect(await logs()).toHaveLength(1);
  });
});
