import { describe, expect, it, vi } from "vitest";
import { handleLinearWebhook } from "@/lib/linear/linear-webhook-api";
import { syncTaskToLinear } from "@/lib/linear/push-task-to-linear";
import { createInMemorySyncLogRepository as createLinearLogs } from "@/lib/linear/sync-log-repository";
import {
  issueUpdatePayload,
  LINEAR_STATES,
  LINEAR_USERS,
  NOW as LINEAR_NOW,
  signedDelivery as signedLinearDelivery,
  WEBHOOK_SECRET as LINEAR_SECRET,
} from "@/lib/linear/testing/linear-webhook-fixtures";
import { createUuidLinearClient } from "@/lib/linear/testing/uuid-linear-client";
import { handleMondayWebhook } from "@/lib/monday-sync/monday-webhook-api";
import { syncTaskToMonday } from "@/lib/monday-sync/push-task-to-monday";
import { createInMemorySyncLogRepository as createMondayLogs } from "@/lib/monday-sync/sync-log-repository";
import {
  BOARD,
  columnChangeEvent,
  ENDPOINT,
  NOW as MONDAY_NOW,
  signedDelivery as signedMondayDelivery,
  SIGNING_SECRET as MONDAY_SECRET,
  statusChangeEvent,
} from "@/lib/monday-sync/testing/monday-webhook-fixtures";
import { createNumericMondayClient } from "@/lib/monday-sync/testing/numeric-monday-client";
import { createInMemoryWebhookEventRepository } from "@/lib/webhooks/webhook-event-repository";
import { mirrorTask } from "./mirror-task";
import { createInMemoryTaskRepository } from "./task-repository";

// Both trackers connected, each webhook mirroring to the other tracker only.
const setup = async () => {
  const tasks = createInMemoryTaskRepository();
  const mondayLogs = createMondayLogs();
  const linearLogs = createLinearLogs();
  const monday = createNumericMondayClient(1_772_099_344);
  const linear = createUuidLinearClient({
    [LINEAR_USERS.bob.id]: ["bob", LINEAR_USERS.bob.name, LINEAR_USERS.bob.email],
  });
  const toMonday = vi.fn(syncTaskToMonday({ tasks, syncLogs: mondayLogs, getMonday: () => monday.client }));
  const toLinear = vi.fn(syncTaskToLinear({ tasks, syncLogs: linearLogs, getLinear: () => linear.client }));

  const task = await tasks.create({
    tenantId: "tenant-a",
    projectId: "project-1",
    title: "Draft homepage",
    description: "Agency scope",
    status: "todo",
    assignee: null,
  });
  await toMonday(task);
  await toLinear(task);
  const linked = (await tasks.getByTenantAndId("tenant-a", task.id))!;
  const issueId = linked.linearIssueId!;
  monday.calls.length = 0;
  linear.calls.length = 0;
  toMonday.mockClear();
  toLinear.mockClear();

  const linearEvents = createInMemoryWebhookEventRepository();
  const mondayEvents = createInMemoryWebhookEventRepository();
  const fromLinear = (options: Parameters<typeof issueUpdatePayload>[0]) =>
    handleLinearWebhook({
      ...signedLinearDelivery(issueUpdatePayload({ issueId, ...options })),
      secret: LINEAR_SECRET,
      now: LINEAR_NOW,
      getRuntime: async () => ({
        tasks,
        syncLogs: linearLogs,
        events: linearEvents,
        findUserId: linear.client.findUserId,
      }),
      mirrorElsewhere: (changed) => mirrorTask(changed, [toMonday]),
    });
  const fromMonday = (payload: unknown) =>
    handleMondayWebhook({
      ...signedMondayDelivery(payload),
      secret: MONDAY_SECRET,
      endpoint: ENDPOINT,
      board: BOARD,
      now: MONDAY_NOW,
      getRuntime: async () => ({
        tasks,
        syncLogs: mondayLogs,
        events: mondayEvents,
        readItem: monday.client.readItem,
      }),
      mirrorElsewhere: (changed) => mirrorTask(changed, [toLinear]),
    });
  return {
    tasks,
    monday,
    linear,
    toMonday,
    toLinear,
    issueId,
    itemId: linked.mondayItemId!,
    fromLinear,
    fromMonday,
    stored: () => tasks.getByTenantAndId("tenant-a", task.id),
  };
};

describe("mirroring between Linear and Monday.com", () => {
  it("sends a Linear status change to Monday.com once, and Monday.com's echo changes nothing", async () => {
    const { monday, linear, toMonday, toLinear, itemId, fromLinear, fromMonday, stored } = await setup();

    const applied = await fromLinear({
      state: LINEAR_STATES.done,
      assignee: null,
      updatedFrom: { stateId: LINEAR_STATES.todo.id },
    });

    expect(applied.body).toMatchObject({ outcome: "success", patch: { status: "done" } });
    expect(toMonday).toHaveBeenCalledOnce();
    expect(toLinear).not.toHaveBeenCalled();
    expect(monday.items.get(itemId)).toMatchObject({ status: "done" });
    expect(linear.calls).toEqual([]);

    // Monday.com reports AgencyOS's own update back.
    const echo = await fromMonday(statusChangeEvent({ itemId, label: "Done" }));

    expect(echo.body).toMatchObject({ outcome: "unchanged" });
    expect(toLinear).not.toHaveBeenCalled();
    expect(toMonday).toHaveBeenCalledOnce();
    expect(await stored()).toMatchObject({ status: "done" });
  });

  it("sends a Monday.com assignee change to Linear once, and Linear's echo changes nothing", async () => {
    const { monday, linear, toMonday, toLinear, issueId, itemId, fromLinear, fromMonday, stored } =
      await setup();
    monday.items.set(itemId, { ...monday.items.get(itemId)!, assignee: "bob" });

    const applied = await fromMonday(columnChangeEvent({ itemId, columnId: "text", columnType: "text" }));

    expect(applied.body).toMatchObject({ outcome: "success", patch: { assignee: "bob" } });
    expect(toLinear).toHaveBeenCalledOnce();
    expect(toMonday).not.toHaveBeenCalled();
    expect(linear.issues.get(issueId)).toMatchObject({ assignee: "bob" });

    // Linear names its user by name and email only; "bob" is the display name.
    const echo = await fromLinear({
      state: LINEAR_STATES.todo,
      assignee: LINEAR_USERS.bob,
      updatedFrom: { assigneeId: null },
    });

    expect(echo.body).toMatchObject({ outcome: "unchanged" });
    expect(toMonday).not.toHaveBeenCalled();
    expect(toLinear).toHaveBeenCalledOnce();
    expect(await stored()).toMatchObject({ assignee: "bob" });
  });

  it("sends two quick Linear changes to Monday.com in the order Linear made them", async () => {
    const { monday, itemId, fromLinear, stored } = await setup();
    const update = monday.client.updateItem;
    let release = () => undefined as void;
    const stalled = new Promise<void>((resolve) => {
      release = resolve;
    });
    const received: Array<string | undefined> = [];
    let calls = 0;
    monday.client.updateItem = async (id, input) => {
      calls += 1;
      if (calls === 1) await stalled;
      received.push(input.status);
      return update(id, input);
    };

    const first = fromLinear({
      state: LINEAR_STATES.inProgress,
      assignee: null,
      updatedFrom: { stateId: LINEAR_STATES.todo.id },
      createdAt: "2026-12-10T11:59:58.000Z",
    });
    await vi.waitFor(() => expect(calls).toBe(1));
    const second = await fromLinear({
      state: LINEAR_STATES.done,
      assignee: null,
      updatedFrom: { stateId: LINEAR_STATES.inProgress.id },
      createdAt: "2026-12-10T11:59:59.000Z",
    });
    expect(second.body).toMatchObject({ outcome: "success", patch: { status: "done" } });
    expect(calls).toBe(1);
    release();
    await first;

    expect(received).toEqual(["working_on_it", "done"]);
    expect(monday.items.get(itemId)).toMatchObject({ status: "done" });
    expect(await stored()).toMatchObject({ status: "done" });
  });
});
