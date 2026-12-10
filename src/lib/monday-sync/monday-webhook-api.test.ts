import { describe, expect, it, vi } from "vitest";
import { createScriptedFetch } from "@/lib/integrations/testing/scripted-fetch";
import type { Task } from "@/lib/tasks/schemas";
import { createInMemoryTaskRepository } from "@/lib/tasks/task-repository";
import { createInMemoryWebhookEventRepository } from "@/lib/webhooks/webhook-event-repository";
import { MondayClientError, type MondayItemSnapshot } from "./monday-client";
import { createMondayHttpClient } from "./monday-http-client";
import {
  handleMondayWebhook,
  MONDAY_WEBHOOK_MAX_BYTES,
  mondayEventKey,
  type MondayWebhookRuntime,
} from "./monday-webhook-api";
import { mondayItemEventSchema } from "./monday-webhook-schemas";
import { createInMemorySyncLogRepository } from "./sync-log-repository";
import {
  BOARD,
  BOARD_ID,
  columnChangeEvent,
  createItemEvent,
  encodeBody,
  ENDPOINT,
  ITEM_ID,
  NOW,
  SIGNING_SECRET,
  signedDelivery,
  signMondayToken,
  statusChangeEvent,
} from "./testing/monday-webhook-fixtures";

const setup = async () => {
  let now = NOW;
  const tasks = createInMemoryTaskRepository();
  const syncLogs = createInMemorySyncLogRepository();
  const events = createInMemoryWebhookEventRepository({ now: () => new Date(now) });
  // What Monday.com holds; each test sets the change it delivers.
  let item: MondayItemSnapshot = {
    id: ITEM_ID,
    title: "Draft homepage",
    description: "Agency scope",
    status: "done",
    statusLabel: "Done",
    assignee: "bob@agency.test",
  };
  const readItem = vi.fn(async (_itemId: string) => item);
  const syncTask = vi.fn();
  const mirrorElsewhere = vi.fn(async (_task: Task) => undefined);
  const runtime: MondayWebhookRuntime & { syncTask: typeof syncTask } = {
    tasks,
    syncLogs,
    events,
    readItem,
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
    mondayItemId: ITEM_ID,
  });
  const deliver = (delivery: { rawBody: Uint8Array; authorization: string | null }) =>
    handleMondayWebhook({
      ...delivery,
      secret: SIGNING_SECRET,
      endpoint: ENDPOINT,
      board: BOARD,
      now,
      getRuntime,
      mirrorElsewhere,
    });
  return {
    tasks,
    syncLogs,
    events,
    readItem,
    syncTask,
    mirrorElsewhere,
    getRuntime,
    task,
    deliver,
    holds: (changes: Partial<MondayItemSnapshot>) => {
      item = { ...item, ...changes };
    },
    stored: () => tasks.getByTenantAndId("tenant-a", task.id),
    logs: () => syncLogs.listByTenant("tenant-a"),
    advance: (ms: number) => {
      now += ms;
    },
    tokenNow: () =>
      signMondayToken({ iat: Math.floor(now / 1000), exp: Math.floor(now / 1000) + 300 }),
  };
};

const keyOf = (payload: unknown) => mondayEventKey(mondayItemEventSchema.parse(payload).event);

describe("handleMondayWebhook", () => {
  it("applies a signed status-only change and leaves the AgencyOS assignee untouched", async () => {
    const { deliver, task, stored, logs, events } = await setup();
    const payload = statusChangeEvent({ label: "Done" });

    const result = await deliver(signedDelivery(payload));

    expect(result).toEqual({
      status: 200,
      body: expect.objectContaining({ outcome: "success", taskId: task.id, patch: { status: "done" } }),
    });
    expect(await stored()).toMatchObject({ status: "done", assignee: "carol@agency.test" });
    expect(await logs()).toHaveLength(1);
    expect(await events.get(keyOf(payload))).toMatchObject({ status: "finished" });
  });

  it("keys a change on the item, event type, column and trigger", () => {
    const key = keyOf(statusChangeEvent());

    expect(key).toEqual({
      provider: "monday",
      eventId: `item:${ITEM_ID}:update_column_value:status:504b2eb76c80f672a18f892c0f700e41`,
    });
    expect(keyOf(columnChangeEvent({ columnId: "text", columnType: "text", triggerUuid: "504b2eb76c80f672a18f892c0f700e41" }))).not.toEqual(key);
  });

  it("applies two fields that one Monday.com change touched", async () => {
    const { deliver, stored } = await setup();
    const triggerUuid = "1f0e2d3c4b5a69788796a5b4c3d2e1f0";

    await deliver(signedDelivery(statusChangeEvent({ label: "Done", triggerUuid })));
    const second = await deliver(
      signedDelivery(columnChangeEvent({ columnId: "text", columnType: "text", triggerUuid })),
    );

    expect(second.body).toMatchObject({ outcome: "success", patch: { assignee: "bob@agency.test" } });
    expect(await stored()).toMatchObject({ status: "done", assignee: "bob@agency.test" });
  });

  it("applies a later change to the same column as a change of its own", async () => {
    const { deliver, stored, logs, holds } = await setup();
    await deliver(signedDelivery(statusChangeEvent({ label: "Done" })));
    holds({ status: "working_on_it", statusLabel: "Working on it" });

    const later = await deliver(
      signedDelivery(
        statusChangeEvent({ label: "Working on it", triggerUuid: "0a1b2c3d4e5f60718293a4b5c6d7e8f9" }),
      ),
    );

    expect(later.body).toMatchObject({ outcome: "success", patch: { status: "in_progress" } });
    expect(await stored()).toMatchObject({ status: "in_progress" });
    expect(await logs()).toHaveLength(2);
  });

  it("never pushes an inbound change back to Monday.com, and mirrors it to the other tracker once", async () => {
    const { deliver, syncTask, mirrorElsewhere, task } = await setup();

    await deliver(signedDelivery(statusChangeEvent({ label: "Done" })));

    expect(syncTask).not.toHaveBeenCalled();
    expect(mirrorElsewhere).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: task.id, status: "done", assignee: "carol@agency.test" }),
    );
  });

  it("mirrors nothing elsewhere when the event changed nothing, was a duplicate or was a conflict", async () => {
    const { deliver, mirrorElsewhere, holds } = await setup();
    const payload = statusChangeEvent({ label: "Done" });
    await deliver(signedDelivery(payload));
    mirrorElsewhere.mockClear();

    await deliver(signedDelivery(payload));
    await deliver(
      signedDelivery(statusChangeEvent({ label: "Done", triggerUuid: "0a1b2c3d4e5f60718293a4b5c6d7e8f9" })),
    );
    holds({ status: null, statusLabel: "Stuck" });
    const conflict = await deliver(
      signedDelivery(statusChangeEvent({ label: "Stuck", triggerUuid: "1a1b2c3d4e5f60718293a4b5c6d7e8f9" })),
    );

    expect(conflict.body).toMatchObject({ outcome: "conflict" });
    expect(mirrorElsewhere).not.toHaveBeenCalled();
  });

  it("answers 200 when mirroring to the other tracker fails, with the change applied", async () => {
    const { deliver, mirrorElsewhere, stored } = await setup();
    mirrorElsewhere.mockRejectedValueOnce(new Error("Synthetic mirror failure"));

    const result = await deliver(signedDelivery(statusChangeEvent({ label: "Done" })));

    expect(result).toMatchObject({ status: 200, body: { outcome: "success" } });
    expect(await stored()).toMatchObject({ status: "done" });
  });

  it("takes the status from Monday.com, so a forged or replayed body cannot choose it", async () => {
    const { deliver, stored, holds } = await setup();
    holds({ status: "working_on_it", statusLabel: "Working on it" });

    // Two bodies with fresh trigger ids, both naming Done, under one valid token.
    const first = await deliver(signedDelivery(statusChangeEvent({ label: "Done" })));
    const second = await deliver(
      signedDelivery(statusChangeEvent({ label: "Done", triggerUuid: "2a1b2c3d4e5f60718293a4b5c6d7e8f9" })),
    );

    expect(first.body).toMatchObject({ outcome: "success", patch: { status: "in_progress" } });
    expect(second.body).toMatchObject({ outcome: "unchanged" });
    expect(await stored()).toMatchObject({ status: "in_progress" });
  });

  it("acknowledges a replayed delivery and changes nothing", async () => {
    const { deliver, tasks, task, stored, logs } = await setup();
    const delivery = signedDelivery(statusChangeEvent({ label: "Done" }));
    await deliver(delivery);
    await tasks.updateByTenantAndId("tenant-a", task.id, { status: "todo" });

    const replay = await deliver(delivery);

    expect(replay).toEqual({
      status: 200,
      body: {
        outcome: "duplicate",
        taskId: task.id,
        message: "This Monday.com change was already applied",
      },
    });
    expect(await stored()).toMatchObject({ status: "todo" });
    expect(await logs()).toHaveLength(1);
  });

  it("treats Monday.com's retry of the same change with a new token as a duplicate", async () => {
    const { deliver, advance, tokenNow, logs } = await setup();
    const payload = statusChangeEvent({ label: "Done" });
    await deliver(signedDelivery(payload));
    advance(60_000);

    const retry = await deliver(signedDelivery(payload, tokenNow()));

    expect(retry.body).toMatchObject({ outcome: "duplicate" });
    expect(await logs()).toHaveLength(1);
  });

  it("refuses a replay once its token has expired, before reaching storage", async () => {
    const { deliver, advance, getRuntime } = await setup();
    const delivery = signedDelivery(statusChangeEvent({ label: "Done" }));
    advance(10 * 60_000);

    const result = await deliver(delivery);

    expect(result).toEqual({ status: 401, body: { error: "Stale webhook token" } });
    expect(getRuntime).not.toHaveBeenCalled();
  });

  it("lets only one of two racing deliveries apply a change", async () => {
    const { deliver, logs } = await setup();
    const delivery = signedDelivery(statusChangeEvent({ label: "Done" }));

    const results = await Promise.all([deliver(delivery), deliver(delivery)]);

    expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
    expect(await logs()).toHaveLength(1);
  });

  it("gives the claim up when applying fails, so Monday.com's retry applies the change", async () => {
    const { deliver, syncLogs, stored, events } = await setup();
    const payload = statusChangeEvent({ label: "Done" });
    const failure = new Error("Synthetic storage unavailable");
    const append = vi.spyOn(syncLogs, "append").mockRejectedValueOnce(failure);

    await expect(deliver(signedDelivery(payload))).rejects.toBe(failure);
    expect(await events.get(keyOf(payload))).toBeNull();

    append.mockRestore();
    const retry = await deliver(signedDelivery(payload));
    expect(retry.body).toMatchObject({ outcome: "unchanged" });
    expect(await stored()).toMatchObject({ status: "done" });
  });

  it("answers 503 and gives the claim up when Monday.com cannot answer the read, so its retry applies the change", async () => {
    const { deliver, readItem, stored, logs, events } = await setup();
    const scripted = createScriptedFetch([
      new TypeError("fetch failed"),
      new TypeError("fetch failed"),
      new TypeError("fetch failed"),
    ]);
    const monday = createMondayHttpClient(
      { MONDAY_API_TOKEN: "test-token", MONDAY_BOARD_ID: BOARD_ID, MONDAY_ASSIGNEE_COLUMN_ID: "text" },
      { fetch: scripted.fetch, sleep: async () => {} },
    );
    readItem.mockImplementationOnce((itemId) => monday.readItem(itemId));
    const payload = columnChangeEvent({ columnId: "text", columnType: "text" });

    const result = await deliver(signedDelivery(payload));

    expect(result).toEqual({
      status: 503,
      body: { error: "Monday.com could not be read just now; send this change again" },
    });
    expect(scripted.remaining()).toBe(0);
    expect(await logs()).toEqual([]);
    expect(await events.get(keyOf(payload))).toBeNull();
    expect(await stored()).toMatchObject({ assignee: "carol@agency.test" });

    const retry = await deliver(signedDelivery(payload));
    expect(retry.body).toMatchObject({ outcome: "success", patch: { assignee: "bob@agency.test" } });
    expect(await logs()).toHaveLength(1);
  });

  it("answers 503 for a 5xx or a rate limit on the read, writing no sync log", async () => {
    const { deliver, readItem, logs, events } = await setup();
    const payload = columnChangeEvent({ columnId: "text", columnType: "text" });
    readItem
      .mockRejectedValueOnce(new MondayClientError("Monday.com request failed (502)", { status: 502, retryable: true }))
      .mockRejectedValueOnce(new MondayClientError("Monday.com request failed (429)", { status: 429, retryAfterSeconds: 60 }));

    expect((await deliver(signedDelivery(payload))).status).toBe(503);
    expect((await deliver(signedDelivery(payload))).status).toBe(503);
    expect(await logs()).toEqual([]);
    expect(await events.get(keyOf(payload))).toBeNull();
  });

  it("finishes a change whose item read is refused for good, with one error in the sync log", async () => {
    const { deliver, readItem, logs, events } = await setup();
    const payload = columnChangeEvent({ columnId: "text", columnType: "text" });
    readItem.mockRejectedValueOnce(
      new MondayClientError("Monday.com request failed (401)", { status: 401 }),
    );

    const result = await deliver(signedDelivery(payload));
    const retry = await deliver(signedDelivery(payload));

    expect(result).toMatchObject({ status: 200, body: { outcome: "error" } });
    expect(retry.body).toMatchObject({ outcome: "duplicate" });
    expect(await logs()).toEqual([expect.objectContaining({ outcome: "error" })]);
    expect(await events.get(keyOf(payload))).toMatchObject({ status: "finished" });
  });

  it("applies a change again after an unfinished claim lapses, changing nothing twice", async () => {
    const { deliver, events, advance, tokenNow, logs } = await setup();
    const payload = statusChangeEvent({ label: "Done" });
    await events.start(keyOf(payload));
    advance(60_000);

    const result = await deliver(signedDelivery(payload, tokenNow()));

    expect(result.body).toMatchObject({ outcome: "success" });
    expect(await logs()).toHaveLength(1);
  });

  it("answers Monday.com's unsigned URL challenge without reaching storage", async () => {
    const { deliver, getRuntime } = await setup();
    const challenge = { challenge: "3eZbrw1aBm2rZgRNFdxV2595E9CY3gmdALWMmHkvFXO7tYXAYM8P" };

    const result = await deliver({ rawBody: encodeBody(challenge), authorization: null });

    expect(result).toEqual({ status: 200, body: challenge });
    expect(getRuntime).not.toHaveBeenCalled();
  });

  it("answers a signed URL challenge", async () => {
    const { deliver } = await setup();

    const result = await deliver(signedDelivery({ challenge: "test-challenge" }));

    expect(result).toEqual({ status: 200, body: { challenge: "test-challenge" } });
  });

  it.each([
    { label: "an event", body: statusChangeEvent({ label: "Done" }) },
    { label: "a challenge with other fields", body: { challenge: "test-challenge", event: {} } },
    { label: "a large challenge", body: { challenge: "c".repeat(2_000) } },
    { label: "a body that is not JSON", body: "not json" },
  ])("refuses an unsigned request with $label before reaching storage", async ({ body }) => {
    const { deliver, getRuntime, stored } = await setup();

    const result = await deliver({ rawBody: encodeBody(body), authorization: null });

    expect(result).toEqual({ status: 401, body: { error: "Unsigned webhook request" } });
    expect(getRuntime).not.toHaveBeenCalled();
    expect(await stored()).toMatchObject({ status: "todo" });
  });

  it("does not read an unsigned body over 1 KiB, even one that holds a challenge", async () => {
    const { deliver, getRuntime } = await setup();
    const padded = `{"challenge": "test-challenge"${" ".repeat(1_024)}}`;

    const result = await deliver({ rawBody: new TextEncoder().encode(padded), authorization: null });

    expect(result).toEqual({ status: 401, body: { error: "Unsigned webhook request" } });
    expect(getRuntime).not.toHaveBeenCalled();
  });

  it.each([
    {
      label: "another secret",
      token: () => signMondayToken({}, { secret: "test-other-secret" }),
      error: "Invalid webhook signature",
    },
    {
      label: "an expired token",
      token: () => signMondayToken({ iat: NOW / 1000 - 600, exp: NOW / 1000 - 300 }),
      error: "Stale webhook token",
    },
    {
      label: "another endpoint",
      token: () => signMondayToken({ aud: "https://other.test/api/webhooks/monday" }),
      error: "Webhook token was issued for another address",
    },
  ])("refuses a request signed with $label before parsing or storage", async ({ token, error }) => {
    const { deliver, getRuntime } = await setup();

    const result = await deliver({ rawBody: encodeBody("{not json"), authorization: token() });

    expect(result).toEqual({ status: 401, body: { error } });
    expect(getRuntime).not.toHaveBeenCalled();
  });

  it("refuses a body over the size limit before verifying it", async () => {
    const { deliver, getRuntime } = await setup();

    const result = await deliver({
      rawBody: new Uint8Array(MONDAY_WEBHOOK_MAX_BYTES + 1),
      authorization: signMondayToken(),
    });

    expect(result).toEqual({ status: 413, body: { error: "Webhook payload too large" } });
    expect(getRuntime).not.toHaveBeenCalled();
  });

  it.each([
    { label: "bytes that are not UTF-8", rawBody: new Uint8Array([0x7b, 0xff, 0x7d]) },
    { label: "a body that is not JSON", rawBody: new TextEncoder().encode("{") },
    { label: "no event", rawBody: encodeBody({ challenge: 1 }) },
    { label: "an event without a type", rawBody: encodeBody({ event: { columnId: "status" } }) },
    {
      label: "a status change without a trigger id",
      rawBody: encodeBody({
        event: { ...statusChangeEvent().event, triggerUuid: undefined },
      }),
    },
    {
      label: "a status change with an item id that is not a number",
      rawBody: encodeBody({ event: { ...statusChangeEvent().event, pulseId: "mon-1" } }),
    },
    {
      label: "an item id beyond a safe integer",
      rawBody: encodeBody({ event: { ...statusChangeEvent().event, pulseId: 2 ** 60 } }),
    },
  ])("refuses a signed request with $label without reaching storage", async ({ rawBody }) => {
    const { deliver, getRuntime } = await setup();

    const result = await deliver({ rawBody, authorization: signMondayToken() });

    expect(result).toEqual({ status: 400, body: { error: "Invalid webhook payload" } });
    expect(getRuntime).not.toHaveBeenCalled();
  });

  it.each([
    { label: "a new item", body: createItemEvent() },
    { label: "a column AgencyOS does not mirror", body: columnChangeEvent({ columnId: "date4", columnType: "date" }) },
    { label: "another board", body: statusChangeEvent({ boardId: "1111111111" }) },
  ])("acknowledges $label without reaching storage", async ({ body }) => {
    const { deliver, getRuntime } = await setup();

    const result = await deliver(signedDelivery(body));

    expect(result).toEqual({ status: 200, body: expect.objectContaining({ outcome: "ignored" }) });
    expect(getRuntime).not.toHaveBeenCalled();
  });

  it("acknowledges a change to an item no Task is linked to, and records nothing", async () => {
    const { deliver, logs, events } = await setup();
    const payload = statusChangeEvent({ itemId: "1999999999" });

    const result = await deliver(signedDelivery(payload));

    expect(result).toEqual({
      status: 200,
      body: { outcome: "ignored", message: "No AgencyOS task is linked to this Monday.com item" },
    });
    expect(await logs()).toEqual([]);
    expect(await events.get(keyOf(payload))).toBeNull();
  });

  it("does not hide a storage failure for a verified event", async () => {
    const { deliver, getRuntime } = await setup();
    const failure = new Error("Synthetic storage unavailable");
    getRuntime.mockRejectedValueOnce(failure);

    await expect(deliver(signedDelivery(statusChangeEvent()))).rejects.toBe(failure);
  });
});
