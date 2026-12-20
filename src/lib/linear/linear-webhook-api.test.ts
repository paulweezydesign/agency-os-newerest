import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createScriptedFetch } from "@/lib/integrations/testing/scripted-fetch";
import { createMongooseTaskRepository } from "@/lib/tasks/mongoose-task-repository";
import type { Task } from "@/lib/tasks/schemas";
import { getTaskModel } from "@/lib/tasks/task-model";
import { createInMemoryTaskRepository, type TaskRepository, type TaskUpdateRecord } from "@/lib/tasks/task-repository";
import { createMongooseWebhookEventRepository } from "@/lib/webhooks/mongoose-webhook-event-repository";
import { getWebhookEventModel } from "@/lib/webhooks/webhook-event-model";
import { createInMemoryWebhookEventRepository } from "@/lib/webhooks/webhook-event-repository";
import { LinearClientError, type LinearIssue } from "./linear-client";
import { createLinearHttpClient } from "./linear-http-client";
import {
  handleLinearWebhook,
  LINEAR_PUSH_WAIT_MS,
  LINEAR_PUSH_WAITS,
  LINEAR_WEBHOOK_MAX_BYTES,
  linearEventKey,
  type LinearWebhookRuntime,
} from "./linear-webhook-api";
import { linearIssueUpdateEventSchema } from "./linear-webhook-schemas";
import { createMongooseSyncLogRepository } from "./mongoose-sync-log-repository";
import { syncTaskToLinear } from "./push-task-to-linear";
import { getSyncLogModel } from "./sync-log-model";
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
import { createUuidLinearClient } from "./testing/uuid-linear-client";

const setup = async () => {
  let now = NOW;
  const tasks = createInMemoryTaskRepository();
  const syncLogs = createInMemorySyncLogRepository();
  const events = createInMemoryWebhookEventRepository({ now: () => new Date(now) });
  const syncTask = vi.fn();
  const findUserId = vi.fn(async (_name: string): Promise<string | null> => null);
  const mirrorElsewhere = vi.fn(async (_task: Task) => undefined);
  // A wait for a push under way passes at once, unless a test gives it something to do.
  const sleep = vi.fn(async (_ms: number) => undefined);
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
    handleLinearWebhook({ ...delivery, secret: WEBHOOK_SECRET, now, getRuntime, mirrorElsewhere, sleep });
  return {
    tasks,
    syncLogs,
    events,
    syncTask,
    findUserId,
    mirrorElsewhere,
    sleep,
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

const canceled = { state: LINEAR_STATES.canceled, updatedFrom: { stateId: LINEAR_STATES.todo.id } };

afterEach(() => {
  vi.restoreAllMocks();
});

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

  it("marks the event finished before the mirror starts, so the claim is not held for it", async () => {
    const { events, mirrorElsewhere, deliver } = await setup();
    let statusAtMirror: string | undefined;
    mirrorElsewhere.mockImplementationOnce(async () => {
      statusAtMirror = (await events.get(keyOf(statusChange)))?.status;
      return undefined;
    });

    await deliver(signedDelivery(issueUpdatePayload(statusChange)));

    expect(statusAtMirror).toBe("finished");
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
        issueUpdatePayload({
          state: LINEAR_STATES.canceled,
          updatedFrom: { stateId: LINEAR_STATES.inProgress.id },
          createdAt: "2026-12-10T11:59:59.900Z",
        }),
      ),
    );

    expect(conflict.body).toMatchObject({ outcome: "conflict" });
    expect(mirrorElsewhere).not.toHaveBeenCalled();
  });

  it("answers 503 and gives the claim up when Linear cannot be asked about the assignee for now", async () => {
    const { tasks, events, syncLogs, mirrorElsewhere, task, findUserId, deliver } = await setup();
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
    expect(mirrorElsewhere).not.toHaveBeenCalled();

    const retry = await deliver(signedDelivery(issueUpdatePayload(change)));
    expect(retry.body).toMatchObject({ outcome: "success", patch: { assignee: "bob@agency.test" } });
    expect(mirrorElsewhere).toHaveBeenCalledOnce();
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
    const { syncLogs, tasks, mirrorElsewhere, task, deliver } = await setup();
    const failure = new Error("Synthetic storage failure");
    vi.spyOn(tasks, "updateByTenantAndId").mockRejectedValueOnce(failure);
    const delivery = signedDelivery(issueUpdatePayload(statusChange));

    await expect(deliver(delivery)).rejects.toBe(failure);
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([]);
    expect(mirrorElsewhere).not.toHaveBeenCalled();
    const retried = await deliver(delivery);

    expect(retried.body).toMatchObject({ outcome: "success" });
    expect(await tasks.getByTenantAndId("tenant-a", task.id)).toMatchObject({ status: "in_progress" });
    expect(await syncLogs.listByTenant("tenant-a")).toHaveLength(1);
    expect(mirrorElsewhere).toHaveBeenCalledOnce();
  });

  it("finishes and mirrors an applied change whose sync log entry could not be written", async () => {
    const { tasks, syncLogs, events, mirrorElsewhere, task, deliver } = await setup();
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(syncLogs, "append").mockRejectedValueOnce(
      new Error("mongodb://test-user:test-password@db.test/agencyos refused the write"),
    );
    const delivery = signedDelivery(issueUpdatePayload(statusChange));

    const result = await deliver(delivery);

    expect(result).toMatchObject({
      status: 200,
      body: { outcome: "success", taskId: task.id, patch: { status: "in_progress" } },
    });
    expect(await tasks.getByTenantAndId("tenant-a", task.id)).toMatchObject({ status: "in_progress" });
    expect(mirrorElsewhere).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: task.id, status: "in_progress", assignee: "carol@agency.test" }),
    );
    expect(await events.get(keyOf(statusChange))).toMatchObject({ status: "finished" });
    expect(consoleError.mock.calls).toEqual([
      ["[linear-sync] could not record the success sync log entry: Error"],
    ]);

    const resent = await deliver(delivery);

    expect(resent.body).toMatchObject({ outcome: "duplicate" });
    expect(mirrorElsewhere).toHaveBeenCalledOnce();
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([]);
  });

  it("gives the event up when a conflict cannot be logged, so Linear's next delivery logs it", async () => {
    const { tasks, syncLogs, events, mirrorElsewhere, task, deliver } = await setup();
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const failure = new Error("Synthetic storage failure");
    vi.spyOn(syncLogs, "append").mockRejectedValueOnce(failure);
    const delivery = signedDelivery(issueUpdatePayload(canceled));

    await expect(deliver(delivery)).rejects.toBe(failure);
    expect(await events.get(keyOf(canceled))).toBeNull();
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([]);

    const resent = await deliver(delivery);

    expect(resent).toMatchObject({ status: 200, body: { outcome: "conflict", patch: {} } });
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([
      expect.objectContaining({ outcome: "conflict", direction: "inbound" }),
    ]);
    expect(await events.get(keyOf(canceled))).toMatchObject({ status: "finished" });
    expect(await tasks.getByTenantAndId("tenant-a", task.id)).toEqual(task);
    expect(mirrorElsewhere).not.toHaveBeenCalled();
    expect(consoleError).not.toHaveBeenCalled();
  });

  it("gives the event up when a canceled state cannot be held, so Linear's next delivery holds it and logs the conflict once", async () => {
    const { tasks, syncLogs, events, mirrorElsewhere, task, deliver } = await setup();
    const failure = new Error("Synthetic storage failure");
    vi.spyOn(tasks, "holdTrackerStatus").mockRejectedValueOnce(failure);
    const delivery = signedDelivery(issueUpdatePayload(canceled));

    await expect(deliver(delivery)).rejects.toBe(failure);
    expect(await events.get(keyOf(canceled))).toBeNull();
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([]);

    const resent = await deliver(delivery);
    const next = await tasks.claimTrackerPush("tenant-a", task.id, "linearIssueId", { token: "next", now: new Date() });

    expect(resent).toMatchObject({ status: 200, body: { outcome: "conflict", patch: {} } });
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([
      expect.objectContaining({ outcome: "conflict", direction: "inbound" }),
    ]);
    expect(await events.get(keyOf(canceled))).toMatchObject({ status: "finished" });
    expect(await tasks.getByTenantAndId("tenant-a", task.id)).toEqual(task);
    expect(next).toMatchObject({ statusMirrored: true });
    expect(mirrorElsewhere).not.toHaveBeenCalled();
  });

  it("mirrors the Task read under the claim, with the change on top, when the read after finishing fails", async () => {
    const { tasks, syncLogs, events, mirrorElsewhere, task, deliver } = await setup();
    const start = events.start;
    // A save that lands after the handler found the Task and before it claimed the event.
    vi.spyOn(events, "start").mockImplementationOnce(async (key) => {
      await tasks.updateByTenantAndId("tenant-a", task.id, { assignee: "dana@agency.test" });
      return start(key);
    });
    const read = tasks.getByTenantAndId;
    const getByTenantAndId = vi
      .spyOn(tasks, "getByTenantAndId")
      .mockImplementationOnce(read)
      .mockRejectedValueOnce(new Error("Synthetic storage failure"));
    const delivery = signedDelivery(issueUpdatePayload(statusChange));

    const result = await deliver(delivery);

    expect(result).toMatchObject({ status: 200, body: { outcome: "success" } });
    expect(getByTenantAndId).toHaveBeenCalledTimes(2);
    const stored = await tasks.getByTenantAndId("tenant-a", task.id);
    expect(stored).toMatchObject({ status: "in_progress", assignee: "dana@agency.test" });
    expect(mirrorElsewhere).toHaveBeenCalledExactlyOnceWith({
      ...stored,
      updatedAt: expect.any(String),
    });
    expect(await events.get(keyOf(statusChange))).toMatchObject({ status: "finished" });
    expect(await syncLogs.listByTenant("tenant-a")).toHaveLength(1);

    const resent = await deliver(delivery);

    expect(resent.body).toMatchObject({ outcome: "duplicate" });
    expect(mirrorElsewhere).toHaveBeenCalledOnce();
  });

  it("mirrors nothing when the Task is gone by the read after finishing", async () => {
    const { tasks, events, mirrorElsewhere, deliver } = await setup();
    const read = tasks.getByTenantAndId;
    const getByTenantAndId = vi
      .spyOn(tasks, "getByTenantAndId")
      .mockImplementationOnce(read)
      .mockResolvedValueOnce(null);

    const result = await deliver(signedDelivery(issueUpdatePayload(statusChange)));

    expect(result).toMatchObject({ status: 200, body: { outcome: "success" } });
    expect(getByTenantAndId).toHaveBeenCalledTimes(2);
    expect(await events.get(keyOf(statusChange))).toMatchObject({ status: "finished" });
    expect(mirrorElsewhere).not.toHaveBeenCalled();
  });

  it("mirrors an applied change once, then fails the delivery, when the event cannot be marked finished", async () => {
    const { tasks, syncLogs, events, mirrorElsewhere, task, deliver, advance } = await setup();
    const failure = new Error("Synthetic storage failure");
    vi.spyOn(events, "finish").mockRejectedValueOnce(failure);
    const delivery = signedDelivery(issueUpdatePayload(statusChange));

    await expect(deliver(delivery)).rejects.toBe(failure);

    expect(await tasks.getByTenantAndId("tenant-a", task.id)).toMatchObject({ status: "in_progress" });
    expect(mirrorElsewhere).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: task.id, status: "in_progress", assignee: "carol@agency.test" }),
    );
    expect(await events.get(keyOf(statusChange))).toMatchObject({ status: "started", attempts: 1 });

    // The claim is still held, so a delivery that arrives now applies and mirrors nothing.
    expect((await deliver(delivery)).status).toBe(409);
    expect(mirrorElsewhere).toHaveBeenCalledOnce();

    advance(60_000);
    const resent = await deliver(
      signedDelivery(issueUpdatePayload({ ...statusChange, webhookTimestamp: NOW + 60_000 })),
    );

    expect(resent).toMatchObject({ status: 200, body: { outcome: "unchanged", patch: {} } });
    expect(await events.get(keyOf(statusChange))).toMatchObject({ status: "finished", attempts: 2 });
    expect(mirrorElsewhere).toHaveBeenCalledOnce();
    expect(await syncLogs.listByTenant("tenant-a")).toHaveLength(1);
  });

  it("mirrors nothing when a conflict-only event cannot be marked finished", async () => {
    const { tasks, events, mirrorElsewhere, task, deliver } = await setup();
    const failure = new Error("Synthetic storage failure");
    vi.spyOn(events, "finish").mockRejectedValueOnce(failure);

    await expect(deliver(signedDelivery(issueUpdatePayload(canceled)))).rejects.toBe(failure);

    expect(await tasks.getByTenantAndId("tenant-a", task.id)).toEqual(task);
    expect(mirrorElsewhere).not.toHaveBeenCalled();
  });

  it.each([
    ["rejects", async () => Promise.reject(new Error("Synthetic mirror failure"))],
    [
      "throws",
      () => {
        throw new Error("Synthetic mirror failure");
      },
    ],
  ])("fails the delivery with the ledger's error when the mirror %s as well", async (_label, mirror) => {
    const { events, mirrorElsewhere, deliver } = await setup();
    const failure = new Error("Synthetic storage failure");
    vi.spyOn(events, "finish").mockRejectedValueOnce(failure);
    mirrorElsewhere.mockImplementationOnce(mirror);

    await expect(deliver(signedDelivery(issueUpdatePayload(statusChange)))).rejects.toBe(failure);

    expect(mirrorElsewhere).toHaveBeenCalledOnce();
  });

  it("mirrors the copy in hand when the event cannot be marked finished and the Task cannot be read again", async () => {
    const { tasks, events, mirrorElsewhere, task, deliver } = await setup();
    const failure = new Error("Synthetic storage failure");
    vi.spyOn(events, "finish").mockRejectedValueOnce(failure);
    const read = tasks.getByTenantAndId;
    vi.spyOn(tasks, "getByTenantAndId")
      .mockImplementationOnce(read)
      .mockRejectedValueOnce(new Error("Synthetic read failure"));

    await expect(deliver(signedDelivery(issueUpdatePayload(statusChange)))).rejects.toBe(failure);

    expect(mirrorElsewhere).toHaveBeenCalledExactlyOnceWith({ ...task, status: "in_progress" });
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

describe("handleLinearWebhook after AgencyOS pushed the assignee", () => {
  // Alice as Linear's users query and IssuePayload name her; "jdoe" is her display name.
  const aliceUser = {
    id: LINEAR_USERS.alice.id,
    name: LINEAR_USERS.alice.name,
    displayName: "jdoe",
    email: LINEAR_USERS.alice.email,
  };
  const issueNode = (assignee: typeof aliceUser | null) => ({
    id: LINEAR_ISSUE_ID,
    identifier: "ENG-123",
    title: "Draft homepage",
    description: "Agency scope",
    trashed: null,
    state: { type: "unstarted" },
    assignee,
  });

  /** Pushes the Task, assigned "jdoe", through the Linear adapter: the issue read, the users query, the update. */
  const pushAssignee = async ({ tasks, syncLogs, task }: Awaited<ReturnType<typeof setup>>) => {
    const scripted = createScriptedFetch([
      { json: { data: { issue: issueNode(null) } } },
      { json: { data: { users: { nodes: [aliceUser] } } } },
      { json: { data: { issueUpdate: { success: true, issue: issueNode(aliceUser) } } } },
    ]);
    const linear = createLinearHttpClient(
      { LINEAR_API_KEY: "test-token", LINEAR_TEAM_ID: "9cfb482a-81e3-4154-b5b9-2c805e70a02d" },
      { fetch: scripted.fetch, sleep: async () => undefined },
    );
    const saved = (await tasks.updateByTenantAndId("tenant-a", task.id, { assignee: "jdoe" }))!;
    const result = await syncTaskToLinear({ tasks, syncLogs, getLinear: () => linear })(saved);
    expect(result.status).toBe("synced");
    expect(scripted.remaining()).toBe(0);
    return saved;
  };

  it("answers Linear's echo and a real change at once, while Linear's users query would never answer", async () => {
    const context = await setup();
    const saved = await pushAssignee(context);
    const { tasks, findUserId, mirrorElsewhere, deliver } = context;
    findUserId.mockImplementation(() => new Promise<string | null>(() => undefined));

    const echo = await deliver(
      signedDelivery(issueUpdatePayload({ assignee: LINEAR_USERS.alice, updatedFrom: { assigneeId: null } })),
    );
    const change = await deliver(
      signedDelivery(
        issueUpdatePayload({
          assignee: LINEAR_USERS.bob,
          updatedFrom: { assigneeId: LINEAR_USERS.alice.id },
          createdAt: "2026-12-10T11:59:59.500Z",
        }),
      ),
    );

    expect(echo).toEqual({ status: 200, body: expect.objectContaining({ outcome: "unchanged", patch: {} }) });
    expect(change).toEqual({
      status: 200,
      body: expect.objectContaining({ outcome: "success", patch: { assignee: "bob@agency.test" } }),
    });
    expect(findUserId).not.toHaveBeenCalled();
    expect(mirrorElsewhere).toHaveBeenCalledExactlyOnceWith({
      ...saved,
      assignee: "bob@agency.test",
      updatedAt: expect.any(String),
    });
    expect(await tasks.getByTenantAndId("tenant-a", saved.id)).toMatchObject({ assignee: "bob@agency.test" });
  });

  it("asks Linear as before once the Task's assignee changed after the push", async () => {
    const context = await setup();
    await pushAssignee(context);
    const { tasks, task, findUserId, deliver } = context;
    await tasks.updateByTenantAndId("tenant-a", task.id, { assignee: "carol@agency.test" });

    const result = await deliver(
      signedDelivery(issueUpdatePayload({ assignee: LINEAR_USERS.alice, updatedFrom: { assigneeId: null } })),
    );

    expect(findUserId).toHaveBeenCalledExactlyOnceWith("carol@agency.test");
    expect(result.body).toMatchObject({ outcome: "success", patch: { assignee: "alice@agency.test" } });
  });
});

// The version AgencyOS's last push to Linear stored, and versions after it.
const PUSHED = "2026-12-10T11:59:59.500Z";
const after = (ms: number) => new Date(Date.parse(PUSHED) + ms).toISOString();
const NOT_NEWER = "This Linear change is no newer than the issue as AgencyOS last pushed it, so the Task was left as it is.";
const KNOWN_LATER = "This Linear change is older than what AgencyOS already knows of the fields it changed, so the Task was left as it is.";
const PUSH_UNDER_WAY = { error: "A push of this Task to Linear is under way; send this change again" };
// The issue a push linked in place of a deleted one.
const NEW_ISSUE_ID = "7d0c1a52-6f2e-4c55-9a3b-0c4d5e6f7a8b";

/** What a push keeps whose answer showed the issue holding the Task's assignee and status. */
const pushedAt = (version: string) => ({ issue: new Date(version), status: new Date(version), assignee: new Date(version) });

/**
 * Takes the Task's claim on Linear as a push does. The answer drops it, saving
 * the versions Linear answered the push with, when one is given.
 */
const pushUnderWay = async (tasks: TaskRepository, task: Task) => {
  await tasks.claimTrackerPush("tenant-a", task.id, "linearIssueId", { token: "under-way", now: new Date() });
  return (version?: string) =>
    tasks.finishTrackerPush("tenant-a", task.id, "linearIssueId", "under-way", undefined, undefined, version === undefined ? undefined : pushedAt(version));
};

describe("handleLinearWebhook while a push of the Task to Linear is under way", () => {
  it("waits for the push to finish, then ignores Linear's report of it", async () => {
    const { tasks, syncLogs, events, mirrorElsewhere, sleep, task, deliver } = await setup();
    const finish = await pushUnderWay(tasks, task);
    // The push sent In Progress; AgencyOS saved Done since.
    const saved = (await tasks.updateByTenantAndId("tenant-a", task.id, { status: "done" }))!;
    sleep.mockImplementationOnce(async () => {
      await finish(PUSHED);
    });
    const echo = { ...statusChange, updatedAt: PUSHED };

    const result = await deliver(signedDelivery(issueUpdatePayload(echo)));

    expect(result).toEqual({
      status: 200,
      body: { outcome: "ignored", taskId: task.id, patch: {}, rejectedFields: [], message: NOT_NEWER },
    });
    expect(sleep.mock.calls).toEqual([[LINEAR_PUSH_WAIT_MS]]);
    expect(await events.get(keyOf(echo))).toMatchObject({ status: "finished" });
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([]);
    expect(mirrorElsewhere).not.toHaveBeenCalled();
    expect(await tasks.getByTenantAndId("tenant-a", task.id)).toEqual(saved);
  });

  it("waits for the push to finish, then applies a newer change and mirrors it once", async () => {
    const { tasks, syncLogs, mirrorElsewhere, sleep, task, deliver } = await setup();
    const finish = await pushUnderWay(tasks, task);
    sleep.mockImplementationOnce(async () => {
      await finish(PUSHED);
    });

    const result = await deliver(signedDelivery(issueUpdatePayload({ ...statusChange, updatedAt: after(1) })));

    expect(result).toMatchObject({ status: 200, body: { outcome: "success", patch: { status: "in_progress" } } });
    expect(sleep).toHaveBeenCalledOnce();
    expect(await syncLogs.listByTenant("tenant-a")).toHaveLength(1);
    expect(mirrorElsewhere).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: task.id, status: "in_progress" }));
  });

  it("answers 503 and gives the claim up when the push stays under way through eight waits of 250 ms", async () => {
    const { tasks, syncLogs, events, mirrorElsewhere, sleep, findUserId, task, deliver } = await setup();
    await pushUnderWay(tasks, task);
    const change = { ...statusChange, updatedAt: after(1) };

    const result = await deliver(signedDelivery(issueUpdatePayload(change)));

    expect(result).toEqual({ status: 503, body: PUSH_UNDER_WAY });
    expect(LINEAR_PUSH_WAITS).toBe(8);
    expect(sleep.mock.calls).toEqual(Array.from({ length: 8 }, () => [250]));
    expect(await events.get(keyOf(change))).toBeNull();
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([]);
    expect(mirrorElsewhere).not.toHaveBeenCalled();
    expect(findUserId).not.toHaveBeenCalled();
    expect(await tasks.getByTenantAndId("tenant-a", task.id)).toEqual(task);
  });

  it.each([
    ["ignores it when the push stored a newer version", after(1), after(-1), "ignored"],
    ["ignores it when the push stored the same version", PUSHED, PUSHED, "ignored"],
    ["applies it when the change is newer than the push", PUSHED, after(1), "success"],
  ])("%s, once the push is done and Linear sends the change again", async (_label, stored, reported, outcome) => {
    const { tasks, syncLogs, events, task, deliver, advance } = await setup();
    const finish = await pushUnderWay(tasks, task);
    const change = { ...statusChange, updatedAt: reported };

    const held = await deliver(signedDelivery(issueUpdatePayload(change)));
    await finish(stored);
    advance(60_000);
    const resent = await deliver(signedDelivery(issueUpdatePayload({ ...change, webhookTimestamp: NOW + 60_000 })));

    expect(held.status).toBe(503);
    expect(resent).toMatchObject({ status: 200, body: { outcome } });
    expect(await events.get(keyOf(change))).toMatchObject({ status: "finished", attempts: 1 });
    expect(await tasks.getByTenantAndId("tenant-a", task.id)).toMatchObject({
      status: outcome === "success" ? "in_progress" : "todo",
    });
    expect(await syncLogs.listByTenant("tenant-a")).toHaveLength(outcome === "success" ? 1 : 0);
  });

  it("answers a report that is not newer 200 ignored, and its duplicate resend 200 duplicate", async () => {
    const { tasks, syncLogs, task, deliver } = await setup();
    const finish = await pushUnderWay(tasks, task);
    await finish(PUSHED);
    const delivery = signedDelivery(issueUpdatePayload({ ...statusChange, updatedAt: PUSHED }));

    const first = await deliver(delivery);
    const resent = await deliver(delivery);

    expect(first).toMatchObject({ status: 200, body: { outcome: "ignored", message: NOT_NEWER } });
    expect(resent).toEqual({
      status: 200,
      body: { outcome: "duplicate", taskId: task.id, message: "This Linear change was already applied" },
    });
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([]);
  });

  it("answers 503 at once, asking Linear about the assignee only once, when a push takes the claim after Linear was asked", async () => {
    const { tasks, syncLogs, events, sleep, findUserId, task, deliver } = await setup();
    await tasks.updateByTenantAndId("tenant-a", task.id, { assignee: "jdoe" });
    findUserId.mockImplementation(async () => {
      await tasks.claimTrackerPush("tenant-a", task.id, "linearIssueId", { token: "after-the-lookup", now: new Date() });
      return null;
    });
    const change = { assignee: LINEAR_USERS.bob, updatedFrom: { assigneeId: LINEAR_USERS.alice.id } };

    const result = await deliver(signedDelivery(issueUpdatePayload(change)));

    expect(result).toEqual({ status: 503, body: PUSH_UNDER_WAY });
    expect(findUserId).toHaveBeenCalledOnce();
    expect(sleep).not.toHaveBeenCalled();
    expect(await events.get(keyOf(change))).toBeNull();
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([]);
    expect(await tasks.getByTenantAndId("tenant-a", task.id)).toMatchObject({ assignee: "jdoe" });
  });

  it.each([
    ["no version is stored", undefined, after(-1)],
    ["the new issue's version is stored", PUSHED, after(-1)],
    ["the report is newer than the new issue's version", PUSHED, after(1)],
  ])(
    "changes nothing for a held report of a deleted issue once a push linked the Task to a new one, when %s",
    async (_label, linkedVersion, reported) => {
      const { tasks, syncLogs, events, mirrorElsewhere, sleep, task, deliver } = await setup();
      // A push found the issue deleted and is creating another.
      await tasks.claimTrackerPush("tenant-a", task.id, "linearIssueId", { token: "replace", now: new Date() });
      sleep.mockImplementationOnce(async () => {
        await tasks.completeTrackerLink(
          "tenant-a",
          task.id,
          "linearIssueId",
          "replace",
          NEW_ISSUE_ID,
          undefined,
          undefined,
          linkedVersion === undefined ? undefined : pushedAt(linkedVersion),
        );
      });
      const change = { assignee: LINEAR_USERS.bob, updatedFrom: { assigneeId: null }, updatedAt: reported };

      const result = await deliver(signedDelivery(issueUpdatePayload(change)));

      expect(result).toMatchObject({
        status: 200,
        body: { outcome: "ignored", message: "No AgencyOS task is linked to this Linear issue" },
      });
      expect(await tasks.getByTenantAndId("tenant-a", task.id)).toMatchObject({
        assignee: "carol@agency.test",
        linearIssueId: NEW_ISSUE_ID,
      });
      expect(await syncLogs.listByTenant("tenant-a")).toEqual([]);
      expect(mirrorElsewhere).not.toHaveBeenCalled();
      expect(await events.get(keyOf(change))).toMatchObject({ status: "finished" });
    },
  );

  it("reads the Task again before each try, so it finds nothing to apply, log or mirror when AgencyOS saved the reported status while the delivery waited", async () => {
    const { tasks, syncLogs, events, mirrorElsewhere, sleep, task, deliver } = await setup();
    const finish = await pushUnderWay(tasks, task);
    sleep.mockImplementationOnce(async () => {
      // While the delivery waits, AgencyOS saves In Progress and the push finishes, keeping no version.
      await tasks.updateByTenantAndId("tenant-a", task.id, { status: "in_progress" });
      await finish();
    });
    const change = { ...statusChange, updatedAt: after(1) };

    const result = await deliver(signedDelivery(issueUpdatePayload(change)));

    expect(result).toMatchObject({ status: 200, body: { outcome: "unchanged", patch: {} } });
    expect(sleep).toHaveBeenCalledOnce();
    expect(await syncLogs.listByTenant("tenant-a")).toEqual([]);
    expect(mirrorElsewhere).not.toHaveBeenCalled();
    expect(await events.get(keyOf(change))).toMatchObject({ status: "finished" });
  });
});

describe("handleLinearWebhook keeps a save made during a push", () => {
  it("keeps a save made during a push when Linear's report of that push arrives before the push finishes", async () => {
    const { tasks, syncLogs, events, deliver, advance } = await setup();
    let version = Date.parse("2026-12-10T11:00:00.000Z");
    const linear = createUuidLinearClient({}, { versionAt: () => new Date((version += 1)) });
    const issue = await linear.client.createIssue({ title: "T", description: "", status: "unstarted", assignee: null });
    const task = await tasks.create({
      tenantId: "tenant-a",
      projectId: "project-1",
      title: "T",
      description: "",
      status: "todo",
      assignee: null,
      linearIssueId: issue.id,
    });
    // Linear applies the first push at once and answers it only when the test says.
    const update = linear.client.updateIssue;
    let applied = () => undefined as void;
    const appliedFirst = new Promise<void>((resolve) => {
      applied = resolve;
    });
    let respond = () => undefined as void;
    const answer = new Promise<void>((resolve) => {
      respond = resolve;
    });
    const received: Array<string | undefined> = [];
    linear.client.updateIssue = async (id, input): Promise<LinearIssue> => {
      const result = await update(id, input);
      received.push(input.status);
      if (received.length === 1) {
        applied();
        await answer;
      }
      return result;
    };
    const sync = syncTaskToLinear({ tasks, syncLogs, getLinear: () => linear.client });

    const first = sync((await tasks.updateByTenantAndId("tenant-a", task.id, { status: "in_progress" }))!);
    await appliedFirst;
    const pushedFirst = linear.issues.get(issue.id)!.updatedAt!.toISOString();
    expect((await sync((await tasks.updateByTenantAndId("tenant-a", task.id, { status: "done" }))!)).status).toBe("superseded");
    // Linear's report of the first push arrives while that push waits for its answer.
    const echo = {
      issueId: issue.id,
      title: "T",
      description: "",
      state: LINEAR_STATES.inProgress,
      assignee: null,
      updatedFrom: { stateId: LINEAR_STATES.todo.id },
      updatedAt: pushedFirst,
    };
    const held = await deliver(signedDelivery(issueUpdatePayload(echo)));
    respond();
    await first;
    advance(60_000);
    const resent = await deliver(signedDelivery(issueUpdatePayload({ ...echo, webhookTimestamp: NOW + 60_000 })));

    expect(held).toEqual({ status: 503, body: PUSH_UNDER_WAY });
    expect(resent).toMatchObject({ status: 200, body: { outcome: "ignored", message: NOT_NEWER } });
    expect(received).toEqual(["started", "completed"]);
    expect(await tasks.getByTenantAndId("tenant-a", task.id)).toMatchObject({ status: "done" });
    expect(linear.issues.get(issue.id)).toMatchObject({ status: "completed" });
    expect(await events.get(keyOf(echo))).toMatchObject({ status: "finished" });
  });
});

describe("handleLinearWebhook for a Task whose assignee matches no single Linear user", () => {
  it("ignores Linear's report of an earlier push during a later push by the status's version, at once, so the Task and Linear end on the later save", async () => {
    const { tasks, syncLogs, deliver, advance } = await setup();
    let version = Date.parse("2026-12-10T11:00:00.000Z");
    // As the adapter: "tech-lead" is no Linear user, so the issue's assignee stays as it is and a push keeps the status's version only.
    const linear = createUuidLinearClient(
      { [LINEAR_USERS.alice.id]: [LINEAR_USERS.alice.email] },
      { versionAt: () => new Date((version += 1)), assignsOnlyMatchedUsers: true },
    );
    const sync = syncTaskToLinear({ tasks, syncLogs, getLinear: () => linear.client });
    const created = await tasks.create({
      tenantId: "tenant-a",
      projectId: "project-1",
      title: "T",
      description: "",
      status: "todo",
      assignee: "tech-lead",
    });
    await sync(created);
    const id = created.id;
    const issueId = (await tasks.getByTenantAndId("tenant-a", id))!.linearIssueId!;
    const save = async (patch: { status?: Task["status"]; title?: string }) =>
      (await tasks.updateByTenantAndId("tenant-a", id, patch))!;
    /** Linear's report of the last write to the issue, which moved it from `from`. */
    const reportOfLastWrite = (from: (typeof LINEAR_STATES)[keyof typeof LINEAR_STATES]) => {
      const issue = linear.issues.get(issueId)!;
      const state = { unstarted: LINEAR_STATES.todo, started: LINEAR_STATES.inProgress, completed: LINEAR_STATES.done }[
        issue.status as "unstarted" | "started" | "completed"
      ];
      return {
        issueId,
        title: issue.title,
        description: issue.description,
        state,
        assignee: null,
        updatedFrom: { stateId: from.id },
        updatedAt: issue.updatedAt!.toISOString(),
      };
    };

    // AgencyOS: In Progress, pushed; Linear's report of that push is slow to arrive.
    await sync(await save({ status: "in_progress" }));
    const first = reportOfLastWrite(LINEAR_STATES.todo);
    // AgencyOS: Done; Linear carries out its push and answers late.
    const update = linear.client.updateIssue;
    let landed = () => undefined as void;
    const hasLanded = new Promise<void>((resolve) => {
      landed = resolve;
    });
    let answer = () => undefined as void;
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    linear.client.updateIssue = async (issue, input): Promise<LinearIssue> => {
      const result = await update(issue, input);
      landed();
      await answered;
      return result;
    };
    const pushing = sync(await save({ status: "done" }));
    await hasLanded;
    const second = reportOfLastWrite(LINEAR_STATES.inProgress);

    // The report of the first push arrives while the second is under way.
    const firstTry = await deliver(signedDelivery(issueUpdatePayload(first)));
    answer();
    await pushing;
    linear.client.updateIssue = update;
    const secondTry = await deliver(signedDelivery(issueUpdatePayload(second)));
    advance(60_000);
    await sync(await save({ title: "T3" }));

    expect(firstTry).toMatchObject({ status: 200, body: { outcome: "ignored", patch: {}, message: KNOWN_LATER } });
    expect(secondTry).toMatchObject({ status: 200, body: { outcome: "unchanged", patch: {} } });
    expect((await tasks.getByTenantAndId("tenant-a", id))!.status).toBe("done");
    expect(linear.issues.get(issueId)).toMatchObject({ status: "completed", assignee: null });
  });
});

type Stores = Pick<LinearWebhookRuntime, "tasks" | "syncLogs" | "events">;

/**
 * AgencyOS pushes In Progress, then a person cancels the issue in Linear and
 * Linear sends its report. When `overtaken`, the operator saves the Task's
 * title before the report is handled: that push leaves the status out and
 * keeps a version newer than the cancel.
 */
const cancelInLinear = async ({ tasks, syncLogs, events }: Stores, tenantId: string, overtaken: boolean) => {
  let version = Date.parse("2026-12-10T11:00:00.000Z");
  const linear = createUuidLinearClient({}, { versionAt: () => new Date((version += 1)) });
  const issue = await linear.client.createIssue({ title: "Draft homepage", description: "Agency scope", status: "unstarted", assignee: null });
  const { id } = await tasks.create({
    tenantId,
    projectId: "project-1",
    title: "Draft homepage",
    description: "Agency scope",
    status: "todo",
    assignee: null,
    linearIssueId: issue.id,
  });
  const sync = syncTaskToLinear({ tasks, syncLogs, getLinear: () => linear.client });
  const save = async (patch: TaskUpdateRecord) => (await tasks.updateByTenantAndId(tenantId, id, patch))!;
  const stored = async () => ({
    task: await tasks.getByTenantAndId(tenantId, id),
    revision: await tasks.getStatusRevision(tenantId, id, "linearIssueId"),
  });

  await sync(await save({ status: "in_progress" }));
  const canceledAt = new Date((version += 1));
  linear.issues.set(issue.id, { ...linear.issues.get(issue.id)!, status: null, updatedAt: canceledAt });
  if (overtaken) await sync(await save({ title: "Ship homepage" }));
  const before = await stored();
  const report = {
    issueId: issue.id,
    state: LINEAR_STATES.canceled,
    assignee: null,
    updatedFrom: { stateId: LINEAR_STATES.inProgress.id },
    createdAt: canceledAt.toISOString(),
  };

  const result = await handleLinearWebhook({
    ...signedDelivery(issueUpdatePayload(report)),
    secret: WEBHOOK_SECRET,
    now: NOW,
    getRuntime: async () => ({ tasks, syncLogs, events, findUserId: async () => null }),
    sleep: async () => undefined,
  });

  return {
    id,
    result,
    before,
    after: await stored(),
    issue: linear.issues.get(issue.id)!,
    inbound: (await syncLogs.listByTenant(tenantId)).filter((entry) => entry.direction === "inbound"),
    event: await events.get(keyOf(report)),
  };
};

const CANCELED = 'Linear status "Canceled" has no AgencyOS equivalent, so the Task status was left as it is.';
const OVERTAKEN = `${CANCELED} A push from AgencyOS landed in Linear after this change, so it was not applied, and Linear may no longer hold that status.`;

const cancelCases = [
  ["after a push of another field landed, logs it as a conflict Linear may no longer hold, answers ignored as before, and writes and holds nothing", true],
  ["before that push, logs it as a conflict as before", false],
] as const;

/** The report is logged once, and changes neither the Task nor what is kept for Linear; Linear stays canceled. */
const expectCancelLogged = (reported: Awaited<ReturnType<typeof cancelInLinear>>, overtaken: boolean) => {
  expect(reported.result).toEqual({
    status: 200,
    body: {
      outcome: overtaken ? "ignored" : "conflict",
      taskId: reported.id,
      patch: {},
      rejectedFields: [],
      message: overtaken ? NOT_NEWER : CANCELED,
    },
  });
  expect(reported.inbound).toEqual([
    expect.objectContaining({
      taskId: reported.id,
      linearIssueId: reported.issue.id,
      outcome: "conflict",
      message: overtaken ? OVERTAKEN : CANCELED,
      // MongoDB leaves the empty patch out of a stored entry.
      details: expect.objectContaining({ identifier: "ENG-123", linearStateType: "canceled" }),
    }),
  ]);
  expect(reported.after).toEqual(reported.before);
  expect(reported.issue).toMatchObject({ status: null, title: overtaken ? "Ship homepage" : "Draft homepage" });
  expect(reported.event).toMatchObject({ status: "finished" });
};

describe("handleLinearWebhook and a Canceled report Linear sends", () => {
  it.each(cancelCases)("%s", async (_label, overtaken) => {
    const stores = {
      tasks: createInMemoryTaskRepository(),
      syncLogs: createInMemorySyncLogRepository(),
      events: createInMemoryWebhookEventRepository({ now: () => new Date(NOW) }),
    };

    expectCancelLogged(await cancelInLinear(stores, "tenant-a", overtaken), overtaken);
  });
});

const STATE_OF = { unstarted: LINEAR_STATES.todo, started: LINEAR_STATES.inProgress, completed: LINEAR_STATES.done } as const;
const USER_OF: Record<string, (typeof LINEAR_USERS)[keyof typeof LINEAR_USERS]> = {
  [LINEAR_USERS.alice.email]: LINEAR_USERS.alice,
  [LINEAR_USERS.bob.email]: LINEAR_USERS.bob,
};

type IssueChange = { status?: keyof typeof STATE_OF; assignee?: string | null };

/**
 * A Task linked to an issue the Linear double stamps with versions, pushed
 * once, so AgencyOS keeps Linear's versions of it. `inLinear` changes the
 * issue as a person does in Linear and answers Linear's report of that change.
 */
const pushedToLinear = async ({ tasks, syncLogs, events }: Stores, tenantId: string, assignee: string | null) => {
  let version = Date.parse("2026-12-10T11:00:00.000Z");
  const versionAt = () => new Date((version += 1));
  const linear = createUuidLinearClient(
    { [LINEAR_USERS.alice.id]: [LINEAR_USERS.alice.email], [LINEAR_USERS.bob.id]: [LINEAR_USERS.bob.email] },
    { versionAt },
  );
  const sync = syncTaskToLinear({ tasks, syncLogs, getLinear: () => linear.client });
  const created = await tasks.create({ tenantId, projectId: "project-1", title: "Draft homepage", description: "Agency scope", status: "todo", assignee });
  await sync(created);
  const { id } = created;
  const issueId = (await tasks.getByTenantAndId(tenantId, id))!.linearIssueId!;
  const inLinear = (change: IssueChange) => {
    const before = linear.issues.get(issueId)!;
    const after = { ...before, ...change, updatedAt: versionAt() };
    linear.issues.set(issueId, after);
    return {
      issueId,
      title: after.title,
      description: after.description,
      state: STATE_OF[after.status as keyof typeof STATE_OF],
      assignee: after.assignee === null ? null : USER_OF[after.assignee]!,
      updatedFrom: {
        ...(change.status === undefined ? {} : { stateId: STATE_OF[before.status as keyof typeof STATE_OF].id }),
        ...(change.assignee === undefined ? {} : { assigneeId: before.assignee === null ? null : USER_OF[before.assignee]!.id }),
      },
      createdAt: after.updatedAt.toISOString(),
    };
  };
  return {
    linear,
    issue: () => linear.issues.get(issueId)!,
    task: () => tasks.getByTenantAndId(tenantId, id),
    save: async (patch: TaskUpdateRecord) => sync((await tasks.updateByTenantAndId(tenantId, id, patch))!),
    inLinear,
    inbound: async () => (await syncLogs.listByTenant(tenantId)).filter((entry) => entry.direction === "inbound"),
    deliver: (report: IssueUpdateOptions) =>
      handleLinearWebhook({
        ...signedDelivery(issueUpdatePayload(report)),
        secret: WEBHOOK_SECRET,
        now: NOW,
        getRuntime: async () => ({ tasks, syncLogs, events, findUserId: async () => null }),
        sleep: async () => undefined,
      }),
  };
};

const lateRetryCases: Array<[string, [IssueChange, IssueChange], { late: string; task: Partial<Task>; issue: IssueChange }]> = [
  [
    "ignores Linear's late report of a status that a later status change made in Linear replaced",
    [{ status: "started" }, { status: "completed" }],
    { late: "ignored", task: { status: "done" }, issue: { status: "completed" } },
  ],
  [
    "ignores Linear's late report of an assignee that a later assignee change made in Linear replaced",
    [{ assignee: LINEAR_USERS.bob.email }, { assignee: LINEAR_USERS.alice.email }],
    { late: "ignored", task: { assignee: LINEAR_USERS.alice.email }, issue: { assignee: LINEAR_USERS.alice.email } },
  ],
  [
    "ignores Linear's late report of a status that was changed back in Linear since",
    [{ status: "started" }, { status: "unstarted" }],
    { late: "ignored", task: { status: "todo" }, issue: { status: "unstarted" } },
  ],
  [
    "still applies Linear's late report of a status when only the assignee changed in Linear since",
    [{ status: "started" }, { assignee: LINEAR_USERS.bob.email }],
    {
      late: "success",
      task: { status: "in_progress", assignee: LINEAR_USERS.bob.email },
      issue: { status: "started", assignee: LINEAR_USERS.bob.email },
    },
  ],
];

/**
 * Two changes made in Linear, one after the other; Linear's report of the
 * later one arrives first and that of the earlier one late (a resend after a
 * 503, for one). Then one more save of the title goes to Linear.
 */
const lateRetry = async (stores: Stores, tenantId: string, changes: [IssueChange, IssueChange]) => {
  const linked = await pushedToLinear(stores, tenantId, null);
  const [earlier, later] = changes.map(linked.inLinear);
  await linked.deliver(later!);
  const late = await linked.deliver(earlier!);
  await linked.save({ title: "Ship homepage" });
  return { late, task: await linked.task(), issue: linked.issue() };
};

/**
 * The Task, assigned `assignee` and pushed once, is saved In Progress; that
 * push lands in Linear just after someone assigned Bob there. Linear's report
 * of Bob arrives while the push is under way, and again once it is done. Then
 * one more save of the title goes to Linear.
 */
const assignedDuringPush = async (stores: Stores, tenantId: string, assignee: string | null) => {
  const linked = await pushedToLinear(stores, tenantId, assignee);
  const update = linked.linear.client.updateIssue;
  let report: IssueUpdateOptions | undefined;
  let landed = () => undefined as void;
  const hasLanded = new Promise<void>((resolve) => {
    landed = resolve;
  });
  let answer = () => undefined as void;
  const answered = new Promise<void>((resolve) => {
    answer = resolve;
  });
  linked.linear.client.updateIssue = async (issueId, input): Promise<LinearIssue> => {
    linked.linear.client.updateIssue = update;
    report = linked.inLinear({ assignee: LINEAR_USERS.bob.email });
    const result = await update(issueId, input);
    landed();
    await answered;
    return result;
  };
  const pushing = linked.save({ status: "in_progress" });
  await hasLanded;
  const held = await linked.deliver(report!);
  answer();
  await pushing;
  const resent = await linked.deliver(report!);
  await linked.save({ title: "Ship homepage" });
  return { held, resent, task: await linked.task(), issue: linked.issue() };
};

const assignedDuringPushCases = [
  ["keeps an assignee set in Linear during a push of the status, for a Task assigned to someone", LINEAR_USERS.alice.email],
  ["keeps an assignee set in Linear during a push of the status, for a Task assigned to no one", null],
] as const;

const expectAssigneeKept = (kept: Awaited<ReturnType<typeof assignedDuringPush>>) => {
  expect(kept.held).toEqual({ status: 503, body: PUSH_UNDER_WAY });
  expect(kept.resent).toMatchObject({ status: 200, body: { outcome: "success", patch: { assignee: LINEAR_USERS.bob.email } } });
  expect(kept.task).toMatchObject({ status: "in_progress", assignee: LINEAR_USERS.bob.email, title: "Ship homepage" });
  expect(kept.issue).toMatchObject({ status: "started", assignee: LINEAR_USERS.bob.email, title: "Ship homepage" });
};

describe("handleLinearWebhook and Linear's version of each field", () => {
  const stores = () => ({
    tasks: createInMemoryTaskRepository(),
    syncLogs: createInMemorySyncLogRepository(),
    events: createInMemoryWebhookEventRepository({ now: () => new Date(NOW) }),
  });

  it.each(lateRetryCases)("%s", async (_label, changes, expected) => {
    const retried = await lateRetry(stores(), "tenant-a", changes);

    expect(retried.late).toMatchObject({ status: 200, body: { outcome: expected.late } });
    expect(retried.task).toMatchObject(expected.task);
    expect(retried.issue).toMatchObject(expected.issue);
  });

  it.each(assignedDuringPushCases)("%s", async (_label, assignee) => {
    expectAssigneeKept(await assignedDuringPush(stores(), "tenant-a", assignee));
  });
});

const mongoUri = process.env.MONGODB_TEST_URI;
// Explicit opt-in; never connect to a production or remote database from this suite.
const mongoEnabled = !!mongoUri && /^mongodb:\/\/(127\.0\.0\.1|localhost):\d+\/[^?]*test[^?]*(\?|$)/.test(mongoUri);
const mongoTenantPrefix = `linear-webhook-test-${randomUUID()}-`;

describe.skipIf(!mongoEnabled)("handleLinearWebhook and a Canceled report Linear sends, with MongoDB (opt-in)", () => {
  const issueIds: string[] = [];
  beforeAll(async () => {
    await mongoose.connect(mongoUri!);
    await Promise.all([getTaskModel().init(), getSyncLogModel().init(), getWebhookEventModel().init()]);
  });
  afterAll(async () => {
    const tenantId = { $regex: `^${mongoTenantPrefix}` };
    await Promise.all([
      getTaskModel().deleteMany({ tenantId }),
      getSyncLogModel().deleteMany({ tenantId }),
      ...issueIds.map((id) => getWebhookEventModel().deleteMany({ provider: "linear", eventId: { $regex: `^issue:${id}:` } })),
    ]);
    await mongoose.disconnect();
  });

  it.each(cancelCases)("%s", async (_label, overtaken) => {
    const stores = {
      tasks: createMongooseTaskRepository(),
      syncLogs: createMongooseSyncLogRepository(),
      events: createMongooseWebhookEventRepository(),
    };

    const reported = await cancelInLinear(stores, `${mongoTenantPrefix}${randomUUID()}`, overtaken);
    issueIds.push(reported.issue.id);

    expectCancelLogged(reported, overtaken);
  });
});

describe.skipIf(!mongoEnabled)("handleLinearWebhook and Linear's version of each field, with MongoDB (opt-in)", () => {
  const tenantPrefix = `${mongoTenantPrefix}fields-`;
  beforeAll(async () => {
    await mongoose.connect(mongoUri!);
    await Promise.all([getTaskModel().init(), getSyncLogModel().init(), getWebhookEventModel().init()]);
  });
  afterAll(async () => {
    const tenantId = { $regex: `^${tenantPrefix}` };
    const issueIds = (await getTaskModel().find({ tenantId }).select({ linearIssueId: 1 }).lean()).map((task) => task.linearIssueId);
    await Promise.all([
      getTaskModel().deleteMany({ tenantId }),
      getSyncLogModel().deleteMany({ tenantId }),
      ...issueIds.map((id) => getWebhookEventModel().deleteMany({ provider: "linear", eventId: { $regex: `^issue:${id}:` } })),
    ]);
    await mongoose.disconnect();
  });
  const stores = () => ({
    tasks: createMongooseTaskRepository(),
    syncLogs: createMongooseSyncLogRepository(),
    events: createMongooseWebhookEventRepository(),
  });

  it.each(lateRetryCases)("%s", async (_label, changes, expected) => {
    const retried = await lateRetry(stores(), `${tenantPrefix}${randomUUID()}`, changes);

    expect(retried.late).toMatchObject({ status: 200, body: { outcome: expected.late } });
    expect(retried.task).toMatchObject(expected.task);
    expect(retried.issue).toMatchObject(expected.issue);
  });

  it.each(assignedDuringPushCases)("%s", async (_label, assignee) => {
    expectAssigneeKept(await assignedDuringPush(stores(), `${tenantPrefix}${randomUUID()}`, assignee));
  });
});
