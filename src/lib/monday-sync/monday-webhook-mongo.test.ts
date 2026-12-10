import { randomInt, randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createMongooseTaskRepository } from "@/lib/tasks/mongoose-task-repository";
import { getTaskModel } from "@/lib/tasks/task-model";
import { createMongooseWebhookEventRepository } from "@/lib/webhooks/mongoose-webhook-event-repository";
import { getWebhookEventModel } from "@/lib/webhooks/webhook-event-model";
import { handleMondayWebhook, type MondayWebhookRuntime } from "./monday-webhook-api";
import { createMongooseSyncLogRepository } from "./mongoose-sync-log-repository";
import { getSyncLogModel } from "./sync-log-model";
import {
  BOARD,
  ENDPOINT,
  NOW,
  SIGNING_SECRET,
  signedDelivery,
  statusChangeEvent,
} from "./testing/monday-webhook-fixtures";

const uri = process.env.MONGODB_TEST_URI;
// Explicit opt-in; never connect to a production or remote database from this suite.
const enabled =
  !!uri &&
  /^mongodb:\/\/(127\.0\.0\.1|localhost):\d+\/[^?]*test[^?]*(\?|$)/.test(uri);
const tenantId = `monday-webhook-test-${randomUUID()}`;
// A fresh item id per run, so this run's ledger records can be found and removed.
const itemId = String(randomInt(3_000_000_000, 3_999_999_999));

describe.skipIf(!enabled)("Monday.com webhook on MongoDB (opt-in)", () => {
  beforeAll(async () => {
    await mongoose.connect(uri!);
    await Promise.all([getTaskModel().init(), getSyncLogModel().init(), getWebhookEventModel().init()]);
  });
  afterAll(async () => {
    await Promise.all([
      getTaskModel().deleteMany({ tenantId }),
      getSyncLogModel().deleteMany({ tenantId }),
      getWebhookEventModel().deleteMany({ provider: "monday", eventId: { $regex: `^item:${itemId}:` } }),
    ]);
    await mongoose.disconnect();
  });

  it("applies a change once across racing and replayed deliveries", async () => {
    const tasks = createMongooseTaskRepository();
    const syncLogs = createMongooseSyncLogRepository();
    const runtime: MondayWebhookRuntime = {
      tasks,
      syncLogs,
      events: createMongooseWebhookEventRepository(),
      // Monday.com holds the change the delivery reports.
      readItem: vi.fn(async (id: string) => ({
        id,
        title: "Draft homepage",
        description: "Agency scope",
        status: "done" as const,
        statusLabel: "Done",
        assignee: "carol@agency.test",
      })),
    };
    const task = await tasks.create({
      tenantId,
      projectId: "project-synthetic",
      title: "Draft homepage",
      description: "Agency scope",
      status: "todo",
      assignee: "carol@agency.test",
      mondayItemId: itemId,
    });
    const delivery = signedDelivery(statusChangeEvent({ itemId, label: "Done" }));
    const deliver = () =>
      handleMondayWebhook({
        ...delivery,
        secret: SIGNING_SECRET,
        endpoint: ENDPOINT,
        board: BOARD,
        now: NOW,
        getRuntime: async () => runtime,
      });

    const racing = await Promise.all([deliver(), deliver()]);
    const replay = await deliver();

    // The second delivery finds the change either being applied or already applied.
    const applied = racing.filter(
      (result) => result.status === 200 && "outcome" in result.body && result.body.outcome === "success",
    );
    const held = racing.filter(
      (result) =>
        result.status === 409 ||
        (result.status === 200 && "outcome" in result.body && result.body.outcome === "duplicate"),
    );
    expect(applied).toHaveLength(1);
    expect(held).toHaveLength(1);
    expect(replay).toMatchObject({ status: 200, body: { outcome: "duplicate", taskId: task.id } });
    expect(await tasks.getByTenantAndId(tenantId, task.id)).toMatchObject({
      status: "done",
      assignee: "carol@agency.test",
    });
    expect(await syncLogs.listByTenant(tenantId)).toEqual([
      expect.objectContaining({ outcome: "success", mondayItemId: itemId, direction: "inbound" }),
    ]);
  });
});
