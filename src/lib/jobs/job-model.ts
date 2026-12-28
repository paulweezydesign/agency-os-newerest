import mongoose, { Schema, type Model } from "mongoose";
import type { PlannedTask } from "./schemas";

const decisionSchema = new Schema(
  {
    decision: { type: String, required: true, enum: ["approve", "deny"] },
    decidedBy: { type: String, required: true },
    decidedAt: { type: Date, required: true },
  },
  { _id: false },
);

const plannedTaskSchema = new Schema(
  {
    id: { type: String, required: true },
    phase: { type: String, required: true },
    title: { type: String, required: true },
    description: { type: String, default: "" },
    dependsOn: { type: [String], default: [] },
    acceptanceCriteria: { type: [String], default: [] },
    assignee: { type: String, default: null },
  },
  { _id: false },
);

const jobSchema = new Schema(
  {
    tenantId: { type: String, required: true },
    projectId: { type: String, required: true },
    description: { type: String, required: true },
    requestKey: { type: String, default: null },
    state: {
      type: String,
      required: true,
      enum: [
        "queued",
        "drafting_brief",
        "drafting_sow",
        "awaiting_approval",
        "creating_tasks",
        "completed",
        "denied",
        "failed",
      ],
    },
    startedBy: { type: String, required: true },
    runId: { type: String, default: null },
    briefArtifactId: { type: String, default: null },
    sowArtifactId: { type: String, default: null },
    // Arrays default to []; undefined keeps the field missing until the plan is saved.
    plannedTasks: { type: [plannedTaskSchema], default: undefined },
    taskIds: { type: [String], default: [] },
    decision: { type: decisionSchema, default: null },
    error: { type: String, default: null },
  },
  { timestamps: true },
);

jobSchema.index({ tenantId: 1, projectId: 1, createdAt: -1 });
// One Job per request key, so a double submit starts one kickoff.
jobSchema.index(
  { tenantId: 1, requestKey: 1 },
  { unique: true, partialFilterExpression: { requestKey: { $type: "string" } } },
);

export type JobDocument = {
  _id: mongoose.Types.ObjectId;
  tenantId: string;
  projectId: string;
  description: string;
  requestKey: string | null;
  state: string;
  startedBy: string;
  runId: string | null;
  briefArtifactId: string | null;
  sowArtifactId: string | null;
  plannedTasks?: Array<Partial<PlannedTask> & Pick<PlannedTask, "title">> | null;
  taskIds: string[];
  decision: { decision: string; decidedBy: string; decidedAt: Date } | null;
  error: string | null;
  createdAt: Date;
  updatedAt: Date;
};

type JobModel = Model<JobDocument>;

const modelName = "Job";

export const getJobModel = (): JobModel => {
  const existing = mongoose.models[modelName] as JobModel | undefined;
  return existing ?? mongoose.model<JobDocument>(modelName, jobSchema);
};
