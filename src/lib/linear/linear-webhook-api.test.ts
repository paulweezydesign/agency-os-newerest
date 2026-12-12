import { afterEach, describe, expect, it, vi } from "vitest";
import { createScriptedFetch } from "@/lib/integrations/testing/scripted-fetch";
import type { Task } from "@/lib/tasks/schemas";
import { createInMemoryTaskRepository } from "@/lib/tasks/task-repository";
import { createInMemoryWebhookEventRepository } from "@/lib/webhooks/webhook-event-repository";
import { LinearClientError } from "./linear-client";
import { createLinearHttpClient } from "./linear-http-client";
import {
  handleLinearWebhook,
  LINEAR_WEBHOOK_MAX_BYTES,
  linearEventKey,
  type LinearWebhookRuntime,
} from "./linear-webhook-api";
import { linearIssueUpdateEventSchema } from "./linear-webhook-schemas";
import { syncTaskToLinear } from "./push-task-to-linear";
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
        issueUpdatePayload({ state: LINEAR_STATES.canceled, updatedFrom: { stateId: LINEAR_STATES.inProgress.id } }),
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
