import mongoose, { Schema, type InferSchemaType, type Model } from "mongoose";
import { webhookEventStatusSchema, webhookProviderSchema } from "./schemas";

const webhookEventSchema = new Schema({
  provider: {
    type: String,
    required: true,
    enum: webhookProviderSchema.options,
  },
  eventId: { type: String, required: true },
  status: {
    type: String,
    required: true,
    enum: webhookEventStatusSchema.options,
  },
  claimId: { type: String, required: true },
  attempts: { type: Number, required: true },
  startedAt: { type: Date, required: true },
  finishedAt: { type: Date, required: false },
});

// One record per provider event, so two deliveries of it cannot both start.
// https://www.mongodb.com/docs/manual/core/index-unique/
webhookEventSchema.index({ provider: 1, eventId: 1 }, { unique: true });

export type WebhookEventDocument = InferSchemaType<typeof webhookEventSchema> & {
  _id: mongoose.Types.ObjectId;
};

type WebhookEventModel = Model<WebhookEventDocument>;

const modelName = "WebhookEvent";

export const getWebhookEventModel = (): WebhookEventModel => {
  const existing = mongoose.models[modelName] as WebhookEventModel | undefined;
  return (
    existing ?? mongoose.model<WebhookEventDocument>(modelName, webhookEventSchema)
  );
};
