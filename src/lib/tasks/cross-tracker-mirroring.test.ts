import { describe, expect, it, vi } from "vitest";
import { LinearClientError } from "@/lib/linear/linear-client";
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
import { MondayClientError } from "@/lib/monday-sync/monday-client";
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
import { createInMemoryTaskRepository, type TaskUpdateRecord } from "./task-repository";

// Both trackers connected, each webhook mirroring to the other tracker only.
// The Task is pushed to both first, unless `onlyLinear`.
const setup = async ({ onlyLinear = false } = {}) => {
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
  if (!onlyLinear) await toMonday(task);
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
    mondayLogs,
    linearLogs,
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

/** The newest outbound entry in a tracker's sync log. */
const lastPush = async (logs: { listByTenant: (tenantId: string) => Promise<Array<{ direction: string }>> }) =>
  (await logs.listByTenant("tenant-a")).find((entry) => entry.direction === "outbound");

describe("mirroring between Linear and Monday.com keeps a tracker-only status", () => {
  it("sends a Monday.com assignee change to Linear without moving an issue canceled in Linear, and logs success", async () => {
    const { monday, linear, toLinear, linearLogs, issueId, itemId, fromLinear, fromMonday, stored } = await setup();
    linear.issues.set(issueId, { ...linear.issues.get(issueId)!, status: null });
    const canceled = await fromLinear({
      state: LINEAR_STATES.canceled,
      assignee: null,
      updatedFrom: { stateId: LINEAR_STATES.todo.id },
    });
    expect(canceled.body).toMatchObject({ outcome: "conflict" });
    monday.items.set(itemId, { ...monday.items.get(itemId)!, assignee: "bob" });

    const applied = await fromMonday(columnChangeEvent({ itemId, columnId: "text", columnType: "text" }));

    expect(applied.body).toMatchObject({ outcome: "success", patch: { assignee: "bob" } });
    expect(toLinear).toHaveBeenCalledOnce();
    expect(linear.issues.get(issueId)).toMatchObject({ status: null, assignee: "bob" });
    expect(await lastPush(linearLogs)).toMatchObject({ outcome: "success", details: { statusSent: false } });
    expect(await stored()).toMatchObject({ status: "todo", assignee: "bob" });

    // Linear reports the assignee change back.
    const echo = await fromLinear({
      state: LINEAR_STATES.canceled,
      assignee: LINEAR_USERS.bob,
      updatedFrom: { assigneeId: null },
    });
    expect(echo.body).toMatchObject({ outcome: "unchanged" });
  });

  it("sends a Linear assignee change to Monday.com without moving an item set to Stuck, and logs success", async () => {
    const { monday, linear, toMonday, mondayLogs, issueId, itemId, fromLinear, fromMonday, stored } = await setup();
    monday.items.set(itemId, { ...monday.items.get(itemId)!, status: null });
    const stuck = await fromMonday(statusChangeEvent({ itemId, label: "Stuck" }));
    expect(stuck.body).toMatchObject({ outcome: "conflict" });
    linear.issues.set(issueId, { ...linear.issues.get(issueId)!, assignee: LINEAR_USERS.bob.email });

    const applied = await fromLinear({
      state: LINEAR_STATES.todo,
      assignee: LINEAR_USERS.bob,
      updatedFrom: { assigneeId: null },
    });

    expect(applied.body).toMatchObject({ outcome: "success", patch: { assignee: LINEAR_USERS.bob.email } });
    expect(toMonday).toHaveBeenCalledOnce();
    expect(monday.items.get(itemId)).toMatchObject({ status: null, assignee: LINEAR_USERS.bob.email });
    expect(await lastPush(mondayLogs)).toMatchObject({ outcome: "success", details: { statusSent: false } });
    expect(await stored()).toMatchObject({ status: "todo", assignee: LINEAR_USERS.bob.email });

    // Monday.com reports the assignee change back.
    const echo = await fromMonday(columnChangeEvent({ itemId, columnId: "text", columnType: "text" }));
    expect(echo.body).toMatchObject({ outcome: "unchanged" });
  });

  it("replaces Monday.com's Stuck with a status changed in Linear", async () => {
    const { monday, itemId, fromLinear, fromMonday, stored } = await setup();
    monday.items.set(itemId, { ...monday.items.get(itemId)!, status: null });
    await fromMonday(statusChangeEvent({ itemId, label: "Stuck" }));

    const applied = await fromLinear({
      state: LINEAR_STATES.done,
      assignee: null,
      updatedFrom: { stateId: LINEAR_STATES.todo.id },
    });

    expect(applied.body).toMatchObject({ outcome: "success", patch: { status: "done" } });
    expect(monday.items.get(itemId)).toMatchObject({ status: "done" });
    expect(await stored()).toMatchObject({ status: "done" });
  });

  it("creates the other tracker's record whole, status included, for a Task it does not hold yet", async () => {
    const { monday, linear, issueId, fromLinear, stored } = await setup({ onlyLinear: true });
    linear.issues.set(issueId, { ...linear.issues.get(issueId)!, assignee: LINEAR_USERS.bob.email });

    await fromLinear({ state: LINEAR_STATES.todo, assignee: LINEAR_USERS.bob, updatedFrom: { assigneeId: null } });

    expect(monday.calls).toEqual([{ method: "createItem" }]);
    const itemId = (await stored())!.mondayItemId!;
    expect(monday.items.get(itemId)).toEqual({
      id: itemId,
      title: "Draft homepage",
      description: "Agency scope",
      status: "not_started",
      assignee: LINEAR_USERS.bob.email,
    });
  });
});

/** A save in AgencyOS, mirrored to both trackers as the Task service does. */
const saveInAgencyOs = async (
  { tasks, toMonday, toLinear, stored }: Awaited<ReturnType<typeof setup>>,
  patch: TaskUpdateRecord,
) => {
  const saved = (await tasks.updateByTenantAndId("tenant-a", (await stored())!.id, patch))!;
  await mirrorTask(saved, [toMonday, toLinear]);
};

describe("mirroring between Linear and Monday.com holds a tracker-only status the tracker reported, not a mapped one", () => {
  it("keeps Monday.com's Stuck, set after Working on it, through AgencyOS saves of other fields, and sends Working on it to Linear", async () => {
    const mirror = await setup();
    const { monday, linear, mondayLogs, issueId, itemId, fromMonday, stored } = mirror;

    monday.items.set(itemId, { ...monday.items.get(itemId)!, status: "working_on_it" });
    const working = await fromMonday(statusChangeEvent({ itemId, label: "Working on it", triggerUuid: "a1" }));
    monday.items.set(itemId, { ...monday.items.get(itemId)!, status: null });
    const stuck = await fromMonday(
      statusChangeEvent({ itemId, label: "Stuck", previousLabel: "Working on it", triggerUuid: "a2" }),
    );
    await saveInAgencyOs(mirror, { assignee: "bob" });

    expect(working.body).toMatchObject({ outcome: "success", patch: { status: "in_progress" } });
    expect(stuck.body).toMatchObject({ outcome: "conflict" });
    expect(monday.items.get(itemId)).toMatchObject({ status: null, assignee: "bob" });
    expect(await lastPush(mondayLogs)).toMatchObject({ outcome: "success", details: { statusSent: false } });
    expect(linear.issues.get(issueId)).toMatchObject({ status: "started", assignee: "bob" });
    expect(await stored()).toMatchObject({ status: "in_progress", assignee: "bob" });
    await saveInAgencyOs(mirror, { title: "Ship homepage" });
    expect(monday.items.get(itemId)).toMatchObject({ status: null, title: "Ship homepage" });

    // A status changed in AgencyOS still replaces Stuck.
    await saveInAgencyOs(mirror, { status: "done" });
    expect(monday.items.get(itemId)).toMatchObject({ status: "done" });
  });

  it("keeps Linear's Canceled, set after In Progress, through AgencyOS saves of other fields, and sends In Progress to Monday.com", async () => {
    const mirror = await setup();
    const { monday, linear, linearLogs, issueId, itemId, fromLinear, stored } = mirror;

    linear.issues.set(issueId, { ...linear.issues.get(issueId)!, status: "started" });
    const started = await fromLinear({
      state: LINEAR_STATES.inProgress,
      assignee: null,
      updatedFrom: { stateId: LINEAR_STATES.todo.id },
    });
    linear.issues.set(issueId, { ...linear.issues.get(issueId)!, status: null });
    const canceled = await fromLinear({
      state: LINEAR_STATES.canceled,
      assignee: null,
      updatedFrom: { stateId: LINEAR_STATES.inProgress.id },
    });
    await saveInAgencyOs(mirror, { assignee: "bob" });

    expect(started.body).toMatchObject({ outcome: "success", patch: { status: "in_progress" } });
    expect(canceled.body).toMatchObject({ outcome: "conflict" });
    expect(linear.issues.get(issueId)).toMatchObject({ status: null, assignee: "bob" });
    expect(await lastPush(linearLogs)).toMatchObject({ outcome: "success", details: { statusSent: false } });
    expect(monday.items.get(itemId)).toMatchObject({ status: "working_on_it", assignee: "bob" });
    expect(await stored()).toMatchObject({ status: "in_progress", assignee: "bob" });
    await saveInAgencyOs(mirror, { title: "Ship homepage" });
    expect(linear.issues.get(issueId)).toMatchObject({ status: null, title: "Ship homepage" });

    // A status changed in AgencyOS still reopens the issue.
    await saveInAgencyOs(mirror, { status: "done" });
    expect(linear.issues.get(issueId)).toMatchObject({ status: "completed" });
  });

  it("sends a status Monday.com reported back to Monday.com once more, which it already holds, then leaves it out", async () => {
    const mirror = await setup();
    const { monday, linear, issueId, itemId, fromMonday, stored } = mirror;
    const update = monday.client.updateItem;
    const sent: Array<string | undefined> = [];
    let release = () => undefined as void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    monday.client.updateItem = async (id, input) => {
      sent.push(input.status);
      const item = await update(id, input);
      if (sent.length === 1) await held;
      return item;
    };

    // AgencyOS moves the Task on; its push reaches Monday.com and has not finished.
    const first = saveInAgencyOs(mirror, { status: "in_progress" });
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    // Someone then marks the item Done in Monday.com.
    monday.items.set(itemId, { ...monday.items.get(itemId)!, status: "done" });
    const done = await fromMonday(
      statusChangeEvent({ itemId, label: "Done", previousLabel: "Working on it", triggerUuid: "b1" }),
    );
    release();
    await first;
    await saveInAgencyOs(mirror, { assignee: "bob" });
    await saveInAgencyOs(mirror, { assignee: "carol@agency.test" });

    expect(done.body).toMatchObject({ outcome: "success", patch: { status: "done" } });
    // Monday.com's report kept nothing, so the next push sends Done again; the one after leaves it out.
    expect(sent).toEqual(["working_on_it", "done", undefined]);
    expect(monday.items.get(itemId)).toMatchObject({ status: "done", assignee: "carol@agency.test" });
    expect(linear.issues.get(issueId)).toMatchObject({ status: "completed" });
    expect(await stored()).toMatchObject({ status: "done", assignee: "carol@agency.test" });
  });

  it("keeps Monday.com's Stuck, set after a status push to it failed, through the next save of another field", async () => {
    const mirror = await setup();
    const { monday, mondayLogs, itemId, fromMonday, stored } = mirror;
    const update = monday.client.updateItem;
    monday.client.updateItem = async () => {
      throw new MondayClientError("Monday.com refused change_multiple_column_values.", { status: 200, outcome: "not_performed" });
    };
    await saveInAgencyOs(mirror, { status: "in_progress" });
    monday.client.updateItem = update;
    expect(monday.items.get(itemId)).toMatchObject({ status: "not_started" });

    // Someone sets Stuck in Monday.com; AgencyOS holds it at the Task's status.
    monday.items.set(itemId, { ...monday.items.get(itemId)!, status: null });
    const stuck = await fromMonday(statusChangeEvent({ itemId, label: "Stuck", previousLabel: "Not started", triggerUuid: "c1" }));
    await saveInAgencyOs(mirror, { assignee: "bob" });

    expect(stuck.body).toMatchObject({ outcome: "conflict" });
    expect(monday.items.get(itemId)).toMatchObject({ status: null, assignee: "bob" });
    expect(await lastPush(mondayLogs)).toMatchObject({ outcome: "success", details: { statusSent: false } });
    expect(await stored()).toMatchObject({ status: "in_progress", assignee: "bob" });
  });

  it("keeps Linear's Canceled, set after a status push to it failed, through the next save of another field", async () => {
    const mirror = await setup();
    const { linear, linearLogs, issueId, fromLinear, stored } = mirror;
    const update = linear.client.updateIssue;
    linear.client.updateIssue = async () => {
      throw new LinearClientError("Linear refused issueUpdate.", { status: 400, outcome: "not_performed" });
    };
    await saveInAgencyOs(mirror, { status: "done" });
    linear.client.updateIssue = update;
    expect(linear.issues.get(issueId)).toMatchObject({ status: "unstarted" });

    linear.issues.set(issueId, { ...linear.issues.get(issueId)!, status: null });
    const canceled = await fromLinear({
      state: LINEAR_STATES.canceled,
      assignee: null,
      updatedFrom: { stateId: LINEAR_STATES.todo.id },
    });
    await saveInAgencyOs(mirror, { assignee: "bob" });

    expect(canceled.body).toMatchObject({ outcome: "conflict" });
    expect(linear.issues.get(issueId)).toMatchObject({ status: null, assignee: "bob" });
    expect(await lastPush(linearLogs)).toMatchObject({ outcome: "success", details: { statusSent: false } });
    expect(await stored()).toMatchObject({ status: "done", assignee: "bob" });
  });

  it.each([
    { label: "a status", statuses: ["in_progress"] as const, label2: "working_on_it" },
    { label: "a status and back", statuses: ["in_progress", "todo"] as const, label2: "not_started" },
  ])("replaces Monday.com's Stuck once AgencyOS changes $label while Stuck's report reads the item", async ({ statuses, label2 }) => {
    const mirror = await setup();
    const { monday, itemId, stored } = mirror;
    monday.items.set(itemId, { ...monday.items.get(itemId)!, status: null });
    const read = gate();
    const readItem = monday.client.readItem;
    const stuck = handleMondayWebhook({
      ...signedMondayDelivery(statusChangeEvent({ itemId, label: "Stuck", triggerUuid: "d1" })),
      secret: MONDAY_SECRET,
      endpoint: ENDPOINT,
      board: BOARD,
      now: MONDAY_NOW,
      getRuntime: async () => ({
        tasks: mirror.tasks,
        syncLogs: mirror.mondayLogs,
        events: createInMemoryWebhookEventRepository(),
        readItem: async (id) => {
          const item = await readItem(id);
          read.entered();
          await read.released;
          return item;
        },
      }),
    });
    await read.reached;

    // AgencyOS changes the status while the item is read, and Monday.com refuses those pushes.
    const update = monday.client.updateItem;
    monday.client.updateItem = async () => {
      throw new MondayClientError("Monday.com refused change_multiple_column_values.", { status: 200, outcome: "not_performed" });
    };
    for (const status of statuses) await saveInAgencyOs(mirror, { status });
    monday.client.updateItem = update;
    read.open();
    expect((await stuck).body).toMatchObject({ outcome: "conflict" });
    await saveInAgencyOs(mirror, { assignee: "bob" });

    // Stuck was read before the Task's status changed, so it is not held.
    expect(monday.items.get(itemId)).toMatchObject({ status: label2, assignee: "bob" });
    expect(await stored()).toMatchObject({ status: statuses.at(-1), assignee: "bob" });
  });

  it("sends AgencyOS's Done to Monday.com when a push of an older status lands over Stuck and finishes while Stuck's report reads the item", async () => {
    const mirror = await setup();
    const { tasks, monday, mondayLogs, itemId, toMonday, stored } = mirror;
    const id = (await stored())!.id;

    // AgencyOS: In Progress. Its push to Monday.com is under way.
    const write = gate();
    const updateItem = monday.client.updateItem;
    monday.client.updateItem = async (item, input) => {
      if (input.status === "working_on_it") {
        write.entered();
        await write.released;
      }
      return updateItem(item, input);
    };
    const pushing = toMonday((await tasks.updateByTenantAndId("tenant-a", id, { status: "in_progress" }))!);
    await write.reached;
    // AgencyOS: Done. Its push gives way, and the push under way pushes again
    // once it finishes; that claim waits.
    const claim = tasks.claimTrackerPush;
    const again = gate();
    let claims = 0;
    vi.spyOn(tasks, "claimTrackerPush").mockImplementation(async (...args) => {
      if (args[2] === "mondayItemId" && (claims += 1) === 2) {
        again.entered();
        await again.released;
      }
      return claim(...args);
    });
    const done = await toMonday((await tasks.updateByTenantAndId("tenant-a", id, { status: "done" }))!);
    expect(done).toMatchObject({ status: "superseded" });

    // Someone sets Stuck; its delivery reads the item, and the answer is slow.
    monday.items.set(itemId, { ...monday.items.get(itemId)!, status: null });
    const answer = gate();
    const stuck = handleMondayWebhook({
      ...signedMondayDelivery(statusChangeEvent({ itemId, label: "Stuck", triggerUuid: "f1" })),
      secret: MONDAY_SECRET,
      endpoint: ENDPOINT,
      board: BOARD,
      now: MONDAY_NOW,
      getRuntime: async () => ({
        tasks,
        syncLogs: mondayLogs,
        events: createInMemoryWebhookEventRepository(),
        readItem: async (item) => {
          const read = await monday.client.readItem(item);
          answer.entered();
          await answer.released;
          return read;
        },
      }),
    });
    await answer.reached;

    // The older push lands over Stuck and finishes; then the read answers,
    // before the push of Done claims.
    write.open();
    await again.reached;
    answer.open();
    expect((await stuck).body).toMatchObject({ outcome: "conflict" });
    again.open();
    await pushing;
    monday.client.updateItem = updateItem;

    // The hold gave way to the push that finished, so Done was sent.
    expect(monday.items.get(itemId)).toMatchObject({ status: "done" });
    expect(await stored()).toMatchObject({ status: "done" });
    expect(await lastPush(mondayLogs)).toMatchObject({ outcome: "success", details: { mapped: { status: "done" } } });
    expect(await lastPush(mondayLogs)).not.toMatchObject({ details: { statusSent: false } });
  });
});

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

describe("mirroring corrects a tracker's report applied after the echo of a later push, on the next push", () => {
  it("sends Done back to Linear after Linear's report of Done and Bob lands behind the echo of a push of In Progress", async () => {
    const mirror = await setup();
    const { tasks, linear, linearLogs, issueId, toLinear, stored } = mirror;
    const id = (await stored())!.id;

    // AgencyOS: In Progress, assigned to Alice. Its push to Linear is under way.
    const write = gate();
    const updateIssue = linear.client.updateIssue;
    linear.client.updateIssue = async (issue, input) => {
      write.entered();
      await write.released;
      return updateIssue(issue, input);
    };
    const saved = (await tasks.updateByTenantAndId("tenant-a", id, { status: "in_progress", assignee: "alice@agency.test" }))!;
    const pushing = toLinear(saved);
    await write.reached;

    // Linear: someone marks the issue Done and assigns Bob before the push lands.
    linear.issues.set(issueId, { ...linear.issues.get(issueId)!, status: "completed", assignee: LINEAR_USERS.bob.email });
    const lookup = gate();
    const events = createInMemoryWebhookEventRepository();
    const deliver = (options: Parameters<typeof issueUpdatePayload>[0]) =>
      handleLinearWebhook({
        ...signedLinearDelivery(issueUpdatePayload({ issueId, ...options })),
        secret: LINEAR_SECRET,
        now: LINEAR_NOW,
        getRuntime: async () => ({
          tasks,
          syncLogs: linearLogs,
          events,
          // Linear is asked who Alice is: no match is saved for her yet.
          findUserId: async (name) => {
            lookup.entered();
            await lookup.released;
            return linear.client.findUserId(name);
          },
        }),
      });
    const reported = deliver({
      state: LINEAR_STATES.done,
      assignee: LINEAR_USERS.bob,
      updatedFrom: { stateId: LINEAR_STATES.todo.id, assigneeId: null },
      createdAt: "2026-12-10T11:59:58.000Z",
    });
    await lookup.reached;

    // The push lands after that change, finishes, and Linear reports it.
    write.open();
    await pushing;
    linear.client.updateIssue = updateIssue;
    expect(linear.issues.get(issueId)).toMatchObject({ status: "started", assignee: "alice@agency.test" });
    const echo = await deliver({
      state: LINEAR_STATES.inProgress,
      assignee: LINEAR_USERS.alice,
      updatedFrom: { stateId: LINEAR_STATES.done.id, assigneeId: LINEAR_USERS.bob.id },
      createdAt: "2026-12-10T11:59:59.000Z",
    });
    expect(echo.body).toMatchObject({ outcome: "unchanged" });

    // The first delivery's lookup answers: it applies Done and Bob, which Linear no longer holds.
    lookup.open();
    expect((await reported).body).toMatchObject({ outcome: "success", patch: { status: "done", assignee: "bob@agency.test" } });
    expect(linear.issues.get(issueId)).toMatchObject({ status: "started" });

    // The next save of another field sends the Task's status, so Linear and the Task agree again.
    await saveInAgencyOs(mirror, { title: "Ship homepage" });

    expect(await stored()).toMatchObject({ status: "done", assignee: "bob@agency.test" });
    expect(linear.issues.get(issueId)).toMatchObject({ status: "completed", assignee: "bob@agency.test" });
    expect(await lastPush(linearLogs)).toMatchObject({ outcome: "success", details: { mapped: { status: "completed" } } });
    expect(await lastPush(linearLogs)).not.toMatchObject({ details: { statusSent: false } });
  });

  it("sends Done back to Monday.com after a read of Done answers behind the echo of a push of Working on it", async () => {
    const mirror = await setup();
    const { tasks, monday, mondayLogs, itemId, toMonday, stored } = mirror;
    const id = (await stored())!.id;

    const write = gate();
    const updateItem = monday.client.updateItem;
    monday.client.updateItem = async (item, input) => {
      write.entered();
      await write.released;
      return updateItem(item, input);
    };
    const pushing = toMonday((await tasks.updateByTenantAndId("tenant-a", id, { status: "in_progress" }))!);
    await write.reached;

    // Someone sets Done in Monday.com; its delivery reads the item, and the answer is slow to arrive.
    monday.items.set(itemId, { ...monday.items.get(itemId)!, status: "done" });
    const answer = gate();
    let reads = 0;
    const events = createInMemoryWebhookEventRepository();
    const deliver = (payload: unknown) =>
      handleMondayWebhook({
        ...signedMondayDelivery(payload),
        secret: MONDAY_SECRET,
        endpoint: ENDPOINT,
        board: BOARD,
        now: MONDAY_NOW,
        getRuntime: async () => ({
          tasks,
          syncLogs: mondayLogs,
          events,
          readItem: async (item) => {
            reads += 1;
            const read = await monday.client.readItem(item);
            if (reads === 1) {
              answer.entered();
              await answer.released;
            }
            return read;
          },
        }),
      });
    const reported = deliver(statusChangeEvent({ itemId, label: "Done", triggerUuid: "e1" }));
    await answer.reached;

    write.open();
    await pushing;
    monday.client.updateItem = updateItem;
    expect(monday.items.get(itemId)).toMatchObject({ status: "working_on_it" });
    const echo = await deliver(statusChangeEvent({ itemId, label: "Working on it", previousLabel: "Done", triggerUuid: "e2" }));
    expect(echo.body).toMatchObject({ outcome: "unchanged" });

    answer.open();
    expect((await reported).body).toMatchObject({ outcome: "success", patch: { status: "done" } });
    expect(monday.items.get(itemId)).toMatchObject({ status: "working_on_it" });

    await saveInAgencyOs(mirror, { title: "Ship homepage" });

    expect(await stored()).toMatchObject({ status: "done" });
    expect(monday.items.get(itemId)).toMatchObject({ status: "done", title: "Ship homepage" });
    expect(await lastPush(mondayLogs)).not.toMatchObject({ details: { statusSent: false } });
  });
});

describe("mirroring holds a tracker-only status only for the record the Task is linked to", () => {
  /**
   * Holds the next hold and the next claim of a push to `field` until the
   * test opens them: a hold slow to reach storage, and the push a link sends
   * on for a status saved while the record was created.
   */
  const slowHoldAndClaim = (tasks: Awaited<ReturnType<typeof setup>>["tasks"], field: "linearIssueId" | "mondayItemId") => {
    const hold = gate();
    const claim = gate();
    const holdTrackerStatus = tasks.holdTrackerStatus;
    const claimTrackerPush = tasks.claimTrackerPush;
    let holds = 0;
    let claims = 0;
    vi.spyOn(tasks, "holdTrackerStatus").mockImplementation(async (...args) => {
      if ((holds += 1) === 1) {
        hold.entered();
        await hold.released;
      }
      return holdTrackerStatus(...args);
    });
    vi.spyOn(tasks, "claimTrackerPush").mockImplementation(async (...args) => {
      if (args[2] === field && (claims += 1) === 1) {
        claim.entered();
        await claim.released;
      }
      return claimTrackerPush(...args);
    });
    return { hold, claim };
  };

  it("sends In Progress to the Linear issue that replaced a deleted one, when the deleted issue's Canceled is held after the link", async () => {
    const mirror = await setup();
    const { tasks, linear, linearLogs, issueId, toLinear, fromLinear, stored } = mirror;
    const id = (await stored())!.id;

    // Someone cancels the issue and deletes it. A save of the title finds it
    // gone and creates another, with the status Linear took; that create waits.
    linear.issues.delete(issueId);
    const create = gate();
    const createIssue = linear.client.createIssue;
    linear.client.createIssue = async (input) => {
      create.entered();
      await create.released;
      return createIssue(input);
    };
    const pushing = toLinear((await tasks.updateByTenantAndId("tenant-a", id, { title: "Ship homepage" }))!);
    await create.reached;
    // AgencyOS: In Progress, while the issue is created. Its push gives way.
    expect(await toLinear((await tasks.updateByTenantAndId("tenant-a", id, { status: "in_progress" }))!)).toMatchObject({
      status: "superseded",
    });

    // The deleted issue's Canceled arrives; its hold is slow to reach storage.
    const { hold, claim } = slowHoldAndClaim(tasks, "linearIssueId");
    const canceled = fromLinear({ state: LINEAR_STATES.canceled, assignee: null, updatedFrom: { stateId: LINEAR_STATES.todo.id } });
    await hold.reached;
    // The new issue is linked, then the hold lands before the push the link sends on claims.
    create.open();
    await claim.reached;
    hold.open();
    expect((await canceled).body).toMatchObject({ outcome: "conflict" });
    claim.open();
    await pushing;
    linear.client.createIssue = createIssue;

    const linked = (await stored())!;
    expect(linked).toMatchObject({ status: "in_progress", title: "Ship homepage" });
    expect(linked.linearIssueId).not.toBe(issueId);
    expect(linear.issues.get(linked.linearIssueId!)).toMatchObject({ status: "started", title: "Ship homepage" });
    expect(await lastPush(linearLogs)).toMatchObject({ outcome: "success", details: { mapped: { status: "started" } } });
    expect(await lastPush(linearLogs)).not.toMatchObject({ details: { statusSent: false } });
  });

  it("sends Working on it to the Monday.com item that replaced a deleted one, when the deleted item still reads Stuck after the link", async () => {
    const mirror = await setup();
    const { tasks, monday, mondayLogs, itemId, toMonday, fromMonday, stored } = mirror;
    const id = (await stored())!.id;

    // Someone sets Stuck and deletes the item; Monday.com still answers a read
    // of it by id. A save of the title finds it gone and creates another.
    monday.items.set(itemId, { ...monday.items.get(itemId)!, status: null });
    const updateItem = monday.client.updateItem;
    monday.client.updateItem = async (item, input) => {
      if (item === itemId) {
        throw new MondayClientError("Monday.com refused change_multiple_column_values: Item not found.", {
          status: 200,
          code: "ResourceNotFoundException",
          outcome: "not_performed",
        });
      }
      return updateItem(item, input);
    };
    const create = gate();
    const createItem = monday.client.createItem;
    monday.client.createItem = async (input) => {
      create.entered();
      await create.released;
      return createItem(input);
    };
    const pushing = toMonday((await tasks.updateByTenantAndId("tenant-a", id, { title: "Ship homepage" }))!);
    await create.reached;
    expect(await toMonday((await tasks.updateByTenantAndId("tenant-a", id, { status: "in_progress" }))!)).toMatchObject({
      status: "superseded",
    });

    const { hold, claim } = slowHoldAndClaim(tasks, "mondayItemId");
    const stuck = fromMonday(statusChangeEvent({ itemId, label: "Stuck", triggerUuid: "g1" }));
    await hold.reached;
    create.open();
    await claim.reached;
    hold.open();
    expect((await stuck).body).toMatchObject({ outcome: "conflict" });
    claim.open();
    await pushing;
    monday.client.createItem = createItem;
    monday.client.updateItem = updateItem;

    const linked = (await stored())!;
    expect(linked).toMatchObject({ status: "in_progress", title: "Ship homepage" });
    expect(linked.mondayItemId).not.toBe(itemId);
    expect(monday.items.get(linked.mondayItemId!)).toMatchObject({ status: "working_on_it", title: "Ship homepage" });
    expect(await lastPush(mondayLogs)).not.toMatchObject({ details: { statusSent: false } });
  });
});
