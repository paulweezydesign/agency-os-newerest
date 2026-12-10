import mongoose, { Schema, type InferSchemaType, type Model } from "mongoose";
import { designReviewStatusSchema } from "./schemas";

const designReviewDocumentSchema = new Schema(
  {
    tenantId: { type: String, required: true },
    projectId: { type: String, required: true },
    title: { type: String, required: true },
    assetUrl: { type: String, required: true },
    figmaUrl: { type: String, required: false },
    figmaFileKey: { type: String, required: false },
    figmaFileName: { type: String, required: false },
    notes: { type: String, required: false },
    annotation: { type: String, required: false },
    status: {
      type: String,
      required: true,
      enum: designReviewStatusSchema.options,
    },
    decidedBy: { type: String, required: false },
    decidedAt: { type: Date, required: false },
  },
  {
    timestamps: { createdAt: true, updatedAt: true },
  },
);

// Serves the per-Project list oldest first; _id orders reviews created in the
// same millisecond.
designReviewDocumentSchema.index({
  tenantId: 1,
  projectId: 1,
  createdAt: 1,
  _id: 1,
});

export type DesignReviewDocument = InferSchemaType<
  typeof designReviewDocumentSchema
> & {
  _id: mongoose.Types.ObjectId;
  createdAt: Date;
};

type DesignReviewModel = Model<DesignReviewDocument>;

const modelName = "DesignReview";

export const getDesignReviewModel = (): DesignReviewModel => {
  const existing = mongoose.models[modelName] as DesignReviewModel | undefined;
  return (
    existing ??
    mongoose.model<DesignReviewDocument>(modelName, designReviewDocumentSchema)
  );
};
