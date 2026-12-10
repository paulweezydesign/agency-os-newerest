import { randomUUID } from "node:crypto";
import { ensureModelIndexes } from "@/lib/db/ensure-model-indexes";
import { getWebhookEventModel } from "./webhook-event-model";
import {
  readWebhookEventKey,
  requireWebhookEventKey,
  WEBHOOK_EVENT_CLAIM_TIMEOUT_MS,
  type WebhookEventRecord,
  type WebhookEventRepository,
  type WebhookEventRepositoryOptions,
} from "./webhook-event-repository";

const isDuplicateKey = (error: unknown): boolean =>
  (error as { code?: number } | null)?.code === 11000;

const toRecord = (doc: {
  provider: WebhookEventRecord["provider"];
  eventId: string;
  status: WebhookEventRecord["status"];
  attempts: number;
  startedAt: Date;
  finishedAt?: Date | null;
}): WebhookEventRecord => ({
  provider: doc.provider,
  eventId: doc.eventId,
  status: doc.status,
  attempts: doc.attempts,
  startedAt: doc.startedAt.toISOString(),
  ...(doc.finishedAt ? { finishedAt: doc.finishedAt.toISOString() } : {}),
});

export const createMongooseWebhookEventRepository = (
  options: WebhookEventRepositoryOptions = {},
): WebhookEventRepository => {
  const now = options.now ?? (() => new Date());
  const claimTimeoutMs = options.claimTimeoutMs ?? WEBHOOK_EVENT_CLAIM_TIMEOUT_MS;

  return {
    start: async (input) => {
      const { provider, eventId } = requireWebhookEventKey(input);
      const model = getWebhookEventModel();
      // The unique index on provider and eventId is what keeps two deliveries
      // from both starting, so wait until it is built.
      await ensureModelIndexes(model);
      const at = now();
      const claimId = randomUUID();

      try {
        await model.create({
          provider,
          eventId,
          status: "started",
          claimId,
          attempts: 1,
          startedAt: at,
        });
        return { status: "started", claimId };
      } catch (error) {
        // E11000: the event is already in the ledger.
        // https://www.mongodb.com/docs/manual/reference/method/db.collection.insertOne/
        if (!isDuplicateKey(error)) throw error;
      }

      // The filter is the whole compare-and-set: only a claim that has lapsed
      // can be taken over, and only by one of two racing deliveries.
      // https://www.mongodb.com/docs/manual/core/write-operations-atomicity/
      const reclaimed = await model
        .findOneAndUpdate(
          {
            provider,
            eventId,
            status: "started",
            startedAt: { $lte: new Date(at.getTime() - claimTimeoutMs) },
          },
          { $set: { claimId, startedAt: at }, $inc: { attempts: 1 } },
          { returnDocument: "after" },
        )
        .exec();
      if (reclaimed) {
        return { status: "started", claimId };
      }

      const current = await model.findOne({ provider, eventId }).exec();
      // A record released between the insert and this read is retried by the provider.
      return current?.status === "finished"
        ? { status: "finished" }
        : { status: "in_progress" };
    },
    finish: async (input, claimId) => {
      const key = readWebhookEventKey(input);
      if (!key) return false;
      // https://mongoosejs.com/docs/api/model.html#Model.updateOne()
      const result = await getWebhookEventModel()
        .updateOne(
          { ...key, status: "started", claimId },
          { $set: { status: "finished", finishedAt: now() } },
        )
        .exec();
      return result.matchedCount === 1;
    },
    release: async (input, claimId) => {
      const key = readWebhookEventKey(input);
      if (!key) return;
      await getWebhookEventModel()
        .deleteOne({ ...key, status: "started", claimId })
        .exec();
    },
    get: async (input) => {
      const key = readWebhookEventKey(input);
      if (!key) return null;
      const doc = await getWebhookEventModel().findOne(key).exec();
      return doc ? toRecord(doc) : null;
    },
  };
};
