import mongoose, { Schema, type InferSchemaType, type Model } from "mongoose";

const structuredBriefSchema = new Schema(
  {
    objectives: { type: [String], default: undefined },
    deliverables: { type: [String], default: undefined },
    constraints: { type: [String], default: undefined },
    assumptions: { type: [String], default: undefined },
    risks: { type: [String], default: undefined },
    unansweredQuestions: { type: [String], default: undefined },
  },
  { _id: false },
);

const projectArtifactSchema = new Schema(
  {
    tenantId: { type: String, required: true, index: true },
    projectId: { type: String, required: true, index: true },
    kind: {
      type: String,
      required: true,
      enum: ["brief", "sow", "mvp_scaffold"],
    },
    title: { type: String, required: true },
    body: { type: String, required: true },
    structuredBrief: {
      type: structuredBriefSchema,
      required: false,
      default: undefined,
    },
  },
  {
    timestamps: { createdAt: true, updatedAt: true },
  },
);

projectArtifactSchema.index({ tenantId: 1, projectId: 1, createdAt: -1 });

export type ProjectArtifactDocument = InferSchemaType<
  typeof projectArtifactSchema
> & {
  _id: mongoose.Types.ObjectId;
  createdAt: Date;
};

type ProjectArtifactModel = Model<ProjectArtifactDocument>;

const modelName = "ProjectArtifact";

export const getProjectArtifactModel = (): ProjectArtifactModel => {
  const existing = mongoose.models[modelName] as
    | ProjectArtifactModel
    | undefined;
  return (
    existing ??
    mongoose.model<ProjectArtifactDocument>(modelName, projectArtifactSchema)
  );
};
