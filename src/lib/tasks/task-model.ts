import mongoose, { Schema, type InferSchemaType, type Model } from "mongoose";

const taskSchema = new Schema(
  {
    tenantId: { type: String, required: true, index: true },
    projectId: { type: String, required: true, index: true },
    title: { type: String, required: true },
    // Not `required`: Mongoose's required check refuses an empty string, and a
    // Task may have no description (the service saves "").
    description: { type: String, default: "" },
    status: {
      type: String,
      required: true,
      enum: ["todo", "in_progress", "done"],
      default: "todo",
    },
    assignee: { type: String, default: null },
    mondayItemId: { type: String, default: null, index: true },
    linearIssueId: { type: String, default: null, index: true },
  },
  {
    timestamps: { createdAt: true, updatedAt: true },
  },
);

taskSchema.index({ tenantId: 1, projectId: 1 });
taskSchema.index({ tenantId: 1, _id: 1 });
// Tracker indexes are declared once on their paths above. Keep the ordinary
// indexes already created by existing deployments; do not implicitly migrate them.

export type TaskDocument = InferSchemaType<typeof taskSchema> & {
  _id: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};

type TaskModel = Model<TaskDocument>;

const modelName = "Task";

export const getTaskModel = (): TaskModel => {
  const existing = mongoose.models[modelName] as TaskModel | undefined;
  return existing ?? mongoose.model<TaskDocument>(modelName, taskSchema);
};
