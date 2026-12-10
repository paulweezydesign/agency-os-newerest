import mongoose, { Schema, type InferSchemaType, type Model } from "mongoose";

const uatItemSchema = new Schema({
  label: { type: String, required: true },
  completed: { type: Boolean, required: true, default: false },
  completedBy: { type: String, required: false },
  completedAt: { type: Date, required: false },
});

const uatChecklistSchema = new Schema(
  {
    tenantId: { type: String, required: true },
    projectId: { type: String, required: true },
    items: [uatItemSchema],
    signedOffAt: { type: Date, required: false },
    signedOffBy: { type: String, required: false },
  },
  {
    timestamps: { createdAt: true, updatedAt: true },
  },
);

// One checklist per Tenant and Project. The repository's upsert relies on this
// index to refuse a second document.
uatChecklistSchema.index({ tenantId: 1, projectId: 1 }, { unique: true });

export type UatChecklistDocument = InferSchemaType<
  typeof uatChecklistSchema
> & {
  _id: mongoose.Types.ObjectId;
  createdAt: Date;
};

type UatChecklistModel = Model<UatChecklistDocument>;

const modelName = "UatChecklist";

export const getUatChecklistModel = (): UatChecklistModel => {
  const existing = mongoose.models[modelName] as UatChecklistModel | undefined;
  return (
    existing ??
    mongoose.model<UatChecklistDocument>(modelName, uatChecklistSchema)
  );
};
