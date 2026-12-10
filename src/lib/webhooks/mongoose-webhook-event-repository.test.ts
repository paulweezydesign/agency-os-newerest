import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMongooseWebhookEventRepository } from "./mongoose-webhook-event-repository";
import { getWebhookEventModel } from "./webhook-event-model";
import { registerWebhookEventRepositoryContract } from "./testing/webhook-event-repository-contract";

const uri = process.env.MONGODB_TEST_URI;
// Explicit opt-in; never connect to a production or remote database from this suite.
const enabled =
  !!uri &&
  /^mongodb:\/\/(127\.0\.0\.1|localhost):\d+\/[^?]*test[^?]*(\?|$)/.test(uri);
const eventPrefix = `webhook-event-test-${randomUUID()}-`;
const ownEvents = { eventId: { $regex: `^${eventPrefix}` } };

describe.skipIf(!enabled)("Mongoose webhook event repository (opt-in)", () => {
  beforeAll(async () => {
    await mongoose.connect(uri!);
    await getWebhookEventModel().init();
  });
  afterAll(async () => {
    await getWebhookEventModel().deleteMany(ownEvents);
    await mongoose.disconnect();
  });

  registerWebhookEventRepositoryContract(createMongooseWebhookEventRepository, {
    eventPrefix,
  });

  it("keeps one record per provider event", async () => {
    const key = { provider: "linear" as const, eventId: `${eventPrefix}${randomUUID()}` };
    await createMongooseWebhookEventRepository().start(key);

    await expect(
      getWebhookEventModel().create({
        ...key,
        status: "started",
        claimId: randomUUID(),
        attempts: 1,
        startedAt: new Date(),
      }),
    ).rejects.toMatchObject({ code: 11000 });
    expect(await getWebhookEventModel().countDocuments(key)).toBe(1);
  });
});
