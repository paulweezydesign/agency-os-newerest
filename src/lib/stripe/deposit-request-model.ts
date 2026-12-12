import mongoose, { Schema, type InferSchemaType, type Model } from "mongoose";

const depositRequestSchema = new Schema(
  {
    tenantId: { type: String, required: true },
    projectId: { type: String, required: true },
    gateId: { type: String, required: true },
    sessionId: { type: String, required: true },
    url: { type: String, required: true },
    /** US dollars, as requested; the webhook credits this, not the event's amount. */
    amount: { type: Number, required: true },
    currency: { type: String, required: true, enum: ["usd"] },
    /** When the Checkout link expires, from Stripe; absent on requests stored before it was kept. */
    expiresAt: { type: Date },
    status: {
      type: String,
      required: true,
      enum: ["open", "processing", "failed", "paid"],
      default: "open",
    },
  },
  { timestamps: { createdAt: true, updatedAt: true } },
);

// One Deposit request per approved gate, and one per Checkout Session.
depositRequestSchema.index({ tenantId: 1, gateId: 1 }, { unique: true });
depositRequestSchema.index({ sessionId: 1 }, { unique: true });
depositRequestSchema.index({ tenantId: 1, projectId: 1, createdAt: -1 });

export type DepositRequestDocument = InferSchemaType<
  typeof depositRequestSchema
> & {
  _id: mongoose.Types.ObjectId;
  createdAt: Date;
};

type DepositRequestModel = Model<DepositRequestDocument>;

const modelName = "DepositRequest";

export const getDepositRequestModel = (): DepositRequestModel => {
  const existing = mongoose.models[modelName] as DepositRequestModel | undefined;
  return (
    existing ??
    mongoose.model<DepositRequestDocument>(modelName, depositRequestSchema)
  );
};
