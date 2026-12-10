import { describe, expect, it, vi } from "vitest";
import type { Task } from "@/lib/tasks/schemas";
import { createInMemoryTaskRepository } from "@/lib/tasks/task-repository";
import { createInMemoryWebhookEventRepository } from "@/lib/webhooks/webhook-event-repository";
import { LinearClientError } from "./linear-client";
import {
  handleLinearWebhook,
  LINEAR_WEBHOOK_MAX_BYTES,
  linearEventKey,
  type LinearWebhookRuntime,
} from "./linear-webhook-api";
import { linearIssueUpdateEventSchema } from "./linear-webhook-schemas";
import { createInMemorySyncLogRepository } from "./sync-log-repository";
import {
  issueUpdatePayload,
  LINEAR_ISSUE_ID,
  LINEAR_STATES,
  LINEAR_USERS,
  NOW,
  signedDelivery,
  signLinearBody,
  WEBHOOK_SECRET,
  type IssueUpdateOptions,
} from "./testing/linear-webhook-fixtures";

const setup = async () => {
  let now = NOW;
  const tasks = createInMemoryTaskRepository();
  const syncLogs = createInMemorySyncLogRepository();
  const events = createInMemoryWebhookEventRepository({ now: () => new Date(now) });
  const syncTask = vi.fn();
  const findUserId = vi.fn(async (_name: string): Promise<string | null> => null);
  const mirrorElsewhere = vi.fn(async (_task: Task) => undefined);
  const runtime: LinearWebhookRuntime & { syncTask: typeof syncTask } = {
    tasks,
    syncLogs,
    events,
    findUserId,
    syncTask,
  };
  const getRuntime = vi.fn(async () => runtime);
  const task = await tasks.create({
    tenantId: "tenant-a",
    projectId: "project-1",
    title: "Draft homepage",
    description: "Agency scope",
    status: "todo",
    assignee: "carol@agency.test",
    linearIssueId: LINEAR_ISSUE_ID,
  });
  const deliver = (delivery: { rawBody: Uint8Array; signature: string | null }) =>
    handleLinearWebhook({ ...delivery, secret: WEBHOOK_SECRET, now, getRuntime, mirrorElsewhere });
  return {
    tasks,
    syncLogs,
    events,
    syncTask,
    findUserId,
    mirrorElsewhere,
    getRuntime,
    task,
    deliver,
    advance: (ms: number) => {
      now += ms;
    },
  };
};

const statusChange = { state: LINEAR_STATES.inProgress, updatedFrom: { stateId: LINEAR_STATES.todo.id } };

const keyOf = (options: IssueUpdateOptions) =>
  linearEventKey(linearIssueUpdateEventSchema.parse(issueUpdatePayload(options)));

describe("handleLinearWebhook", () => {
  it("applies a verified status-only change and leaves the AgencyOS assignee untouched", async () => {
    const { tasks, syncLogs, events, task, deliver } = await setup();
    const change = { ...statusChange, assignee: LINEAR_USERS.bob };

    const result = await deliver(signedDelivery(issueUpdatePayload(change)));

    expect(result).toEqual({
      status: 200,
      body: expect.objectContaining({ outcome: "success", taskId: task.id }),
    });
    expect(await tasks.getByTenantAndId("tenant-a", task.id)).toMatchObject({
      status: "in_progress",
      assignee: "carol@agency.test",
    });
    expect(await syncLogs.listByTenant("tenant-a")).toHaveLength(1);
    expect(await events.get(keyOf(change))).toMatchObject({ status: "finished" });
  });

  it("keys a change on the signed issue id, action time and replaced values", () => {
    const key = keyOf(statusChange);

    expect(key.provider).toBe("linear");
    expect(key.eventId).toMatch(
      new RegExp(`^issue:${LINEAR_ISSUE_ID}:2026-12-10T11:59:59\\.000Z:[0-9a-f]{64}$`),
    );
    expect(keyOf({ ...statusChange, webhookTimestamp: NOW + 1_000 })).toEqual(key);
    expect(keyOf({ ...statusChange, updatedFrom: { stateId: LINEAR_STATES.done.id } })).not.toEqual(key);
  });

  it("applies two different changes Linear made to the issue in the same millisecond", async () => {
    const { tasks, syncLogs, task, deliver } = await setup();
    await deliver(signedDelivery(issueUpdatePayload(statusChange)));

    const second = await deliver(
      signedDelivery(
        issueUpdatePayload({
          state: LINEAR_STATES.inProgress,
          assignee: LINEAR_USERS.bob,
          updatedFrom: { assigneeId: LINEAR_USERS.alice.id },
        }),
      ),
    );

    expect(second.body).toMatchObject({ outcome: "success", patch: { assignee: "bob@agency.test" } });
    expect(await tasks.getByTenantAndId("tenant-a", task.id)).toMatchObject({
      status: "in_progress",
      assignee: "bob@agency.test",
    });
    expect(await syncLogs.listByTenant("tenant-a")).toHaveLength(2);
  });

  it("never pushes an inbound change back to Linear, and mirrors it to the other tracker once", async () => {
    const { syncTask, mirrorElsewhere, task, deliver } = await setup();

    await deliver(signedDelivery(issueUpdatePayload(statusChange)));

    expect(syncTask).not.toHaveBeenCalled();
    expect(mirrorElsewhere).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: task.id, status: "in_progress", assignee: "carol@agency.test" }),
    );
  });

  it("mirrors nothing elsewhere for an echo, a duplicate or a conflict", async () => {
    const { mirrorElsewhere, deliver } = await setup();
    const delivery = signedDelivery(issueUpdatePayload(statusChange));
    await deliver(delivery);
    mirrorElsewhere.mockClear();

    await deliver(delivery);
    await deliver(
      signedDelivery(issueUpdatePayload({ ...statusChange, createdAt: "2026-12-10T11:59:59.500Z" })),
    );
    const conflict = await deliver(
      signedDelivery(
        issueUpdatePayload({ state: LINEAR_STATES.canceled, updatedFrom: { stateId: LINEAR_STATES.inProgress.id } }),
      ),
    );

    expect(conflict.body).toMatchObject({ outcome: "conflict" });
    expect(mirrorElsewhere).not.toHaveBeenCalled();
  });

  it("answers 503 and gives the claim up when Linear cannot be asked about the assignee for now", async () => {
    const { tasks, events, syncLogs, task, findUserId, deliver } = await setup();
    await tasks.updateByTenantAndId("tenant-a", task.id, { assignee: "jdoe" });
    findUserId.mockRejectedValueOnce(
      new LinearClientError("Linear request failed (503)", { status: 503, retryable: true }),
    );
    const change = { assignee: LINEAR_USERS.bob, updatedFrom: { assigneeId: LINEAR_USERS.alice.id } };

    const result = await deliver(signedDelivery(issueUpdatePayload(change)));

    expect(result).toEqual({
      status: 503,
      body: { error: "Linear could not be asked about the assignee just now; send this change again" },
    });
    expect(await events.get(keyOf(change))).toBeNull();
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([]);

    const retry = await deliver(signedDelivery(issueUpdatePayload(change)));
    expect(retry.body).toMatchObject({ outcome: "success", patch: { assignee: "bob@agency.test" } });
  });

  it("acknowledges a replayed delivery and changes nothing", async () => {
    const { tasks, syncLogs, task, deliver } = await setup();
    const delivery = signedDelivery(issueUpdatePayload(statusChange));
    await deliver(delivery);
    await tasks.updateByTenantAndId("tenant-a", task.id, { status: "done" });

    const replay = await deliver(delivery);

    expect(replay).toEqual({
      status: 200,
      body: {
        outcome: "duplicate",
        taskId: task.id,
        message: "This Linear change was already applied",
      },
    });
    expect(await tasks.getByTenantAndId("tenant-a", task.id)).toMatchObject({ status: "done" });
    expect(await syncLogs.listByTenant("tenant-a")).toHaveLength(1);
  });

  it("treats Linear's resend of the same change with a new timestamp as a duplicate", async () => {
    const { syncLogs, deliver, advance } = await setup();
    await deliver(signedDelivery(issueUpdatePayload(statusChange)));
    advance(60 * 60 * 1000);

    const resent = await deliver(
      signedDelivery(issueUpdatePayload({ ...statusChange, webhookTimestamp: NOW + 60 * 60 * 1000 })),
    );

    expect(resent.body).toMatchObject({ outcome: "duplicate" });
    expect(await syncLogs.listByTenant("tenant-a")).toHaveLength(1);
  });

  it("refuses a stale delivery before reaching storage", async () => {
    const { tasks, task, getRuntime, deliver, advance } = await setup();
    const delivery = signedDelivery(issueUpdatePayload(statusChange));
    advance(60_001);

    const result = await deliver(delivery);

    expect(result).toEqual({ status: 401, body: { error: "Stale webhook timestamp" } });
    expect(getRuntime).not.toHaveBeenCalled();
    expect(await tasks.getByTenantAndId("tenant-a", task.id)).toEqual(task);
  });

  it.each([
    ["a missing signature", (delivery: { rawBody: Uint8Array; signature: string }) => ({ ...delivery, signature: null })],
    ["a wrong signature", (delivery: { rawBody: Uint8Array; signature: string }) => ({ ...delivery, signature: "0".repeat(64) })],
    ["another secret", () => signedDelivery(issueUpdatePayload(statusChange), "another-test-secret")],
  ])("refuses %s before reaching storage", async (_label, change) => {
    const { getRuntime, deliver } = await setup();

    const result = await deliver(change(signedDelivery(issueUpdatePayload(statusChange))));

    expect(result).toEqual({ status: 401, body: { error: "Invalid webhook signature" } });
    expect(getRuntime).not.toHaveBeenCalled();
  });

  it.each([
    ["not JSON", signLinearBody("{")],
    ["without a type or action", signLinearBody(`{"webhookTimestamp":${NOW}}`)],
    [
      "an Issue update without a state",
      signedDelivery({ ...issueUpdatePayload(), data: { id: LINEAR_ISSUE_ID, title: "Draft homepage" } }),
    ],
    [
      "an Issue update without previous values",
      signedDelivery({ ...issueUpdatePayload(), updatedFrom: undefined }),
    ],
  ])("refuses a signed body that is %s without initialising storage", async (_label, delivery) => {
    const { getRuntime, deliver } = await setup();

    const result = await deliver(delivery);

    expect(result).toEqual({ status: 400, body: { error: "Invalid webhook payload" } });
    expect(getRuntime).not.toHaveBeenCalled();
  });

  it("refuses a body over the size limit before verifying it", async () => {
    const { getRuntime, deliver } = await setup();

    const result = await deliver({
      rawBody: new Uint8Array(LINEAR_WEBHOOK_MAX_BYTES + 1),
      signature: "0".repeat(64),
    });

    expect(result).toEqual({ status: 413, body: { error: "Webhook payload too large" } });
    expect(getRuntime).not.toHaveBeenCalled();
  });

  it.each([
    ["a comment", { ...issueUpdatePayload(), type: "Comment", data: { id: "comment-1", body: "Hi" } }],
    ["an issue being created", { ...issueUpdatePayload(), action: "create" }],
    ["an issue being removed", { ...issueUpdatePayload(), action: "remove" }],
  ])("acknowledges %s without initialising storage", async (_label, payload) => {
    const { getRuntime, deliver } = await setup();

    const result = await deliver(signedDelivery(payload));

    expect(result).toEqual({
      status: 200,
      body: { outcome: "ignored", message: "AgencyOS applies only Linear issue updates" },
    });
    expect(getRuntime).not.toHaveBeenCalled();
  });

  it("acknowledges an update to an issue no Task is linked to and writes nothing", async () => {
    const { syncLogs, events, deliver } = await setup();
    const change = { ...statusChange, issueId: "99999999-0000-4000-8000-000000000009" };

    const result = await deliver(signedDelivery(issueUpdatePayload(change)));

    expect(result).toEqual({
      status: 200,
      body: { outcome: "ignored", message: "No AgencyOS task is linked to this Linear issue" },
    });
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([]);
    expect(await events.get(keyOf(change))).toBeNull();
  });

  it("asks Linear to retry while another delivery of the same change is being applied", async () => {
    const { tasks, events, task, deliver } = await setup();
    await events.start(keyOf(statusChange));

    const result = await deliver(signedDelivery(issueUpdatePayload(statusChange)));

    expect(result).toEqual({
      status: 409,
      body: { error: "This Linear change is being applied by another delivery" },
    });
    expect(await tasks.getByTenantAndId("tenant-a", task.id)).toEqual(task);
  });

  it("gives the event up when applying fails, so Linear's next delivery applies it", async () => {
    const { syncLogs, tasks, task, deliver } = await setup();
    const failure = new Error("Synthetic storage failure");
    vi.spyOn(tasks, "updateByTenantAndId").mockRejectedValueOnce(failure);
    const delivery = signedDelivery(issueUpdatePayload(statusChange));

    await expect(deliver(delivery)).rejects.toBe(failure);
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([]);
    const retried = await deliver(delivery);

    expect(retried.body).toMatchObject({ outcome: "success" });
    expect(await tasks.getByTenantAndId("tenant-a", task.id)).toMatchObject({ status: "in_progress" });
    expect(await syncLogs.listByTenant("tenant-a")).toHaveLength(1);
  });

  it("logs a Linear status with no AgencyOS equivalent as a conflict and changes nothing", async () => {
    const { tasks, syncLogs, task, deliver } = await setup();

    const result = await deliver(
      signedDelivery(
        issueUpdatePayload({ state: LINEAR_STATES.canceled, updatedFrom: { stateId: LINEAR_STATES.todo.id } }),
      ),
    );

    expect(result.body).toMatchObject({ outcome: "conflict" });
    expect(await tasks.getByTenantAndId("tenant-a", task.id)).toEqual(task);
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([
      expect.objectContaining({ outcome: "conflict", direction: "inbound" }),
    ]);
  });
});
