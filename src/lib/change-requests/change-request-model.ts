import mongoose, { Schema, type InferSchemaType, type Model } from "mongoose";
import { changeRequestSchema, changeRequestStatusSchema } from "./schemas";

const changeRequestDocumentSchema = new Schema(
  {
    tenantId: { type: String, required: true },
    projectId: { type: String, required: true },
    title: { type: String, required: true },
    scopeImpact: { type: String, required: true },
    timelineImpact: { type: String, required: true },
    budgetImpact: { type: Number, required: true },
    status: {
      type: String,
      required: true,
      enum: changeRequestStatusSchema.options,
    },
    createdBy: { type: String, required: true },
    createdByRole: {
      type: String,
      required: true,
      enum: changeRequestSchema.shape.createdByRole.options,
    },
    agencyApprovedBy: { type: String, required: false },
    clientApprovedBy: { type: String, required: false },
    decidedAt: { type: Date, required: false },
  },
  {
    timestamps: { createdAt: true, updatedAt: true },
  },
);

// Serves the per-Project list oldest first; _id orders records created in the
// same millisecond.
changeRequestDocumentSchema.index({
  tenantId: 1,
  projectId: 1,
  createdAt: 1,
  _id: 1,
});

export type ChangeRequestDocument = InferSchemaType<
  typeof changeRequestDocumentSchema
> & {
  _id: mongoose.Types.ObjectId;
  createdAt: Date;
};

type ChangeRequestModel = Model<ChangeRequestDocument>;

const modelName = "ChangeRequest";

export const getChangeRequestModel = (): ChangeRequestModel => {
  const existing = mongoose.models[modelName] as
    | ChangeRequestModel
    | undefined;
  return (
    existing ??
    mongoose.model<ChangeRequestDocument>(
      modelName,
      changeRequestDocumentSchema,
    )
  );
};
