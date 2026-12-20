import mongoose, { Schema, type InferSchemaType, type Model } from "mongoose";

// A push to a tracker holds one of these until it finishes or links the
// Task's record. Claims stored before `pending` existed have no mark.
const trackerLinkClaimSchema = new Schema(
  {
    token: { type: String, required: true },
    at: { type: Date, required: true },
    // Set when another push gave way to this one, so the holder pushes again.
    pending: { type: Boolean },
  },
  { _id: false },
);

// The Linear user the last push to Linear matched the assignee to. Written
// with that push's finish or link, forgotten by a Linear report of the
// assignee, and read only by the Linear webhook and the next push to Linear;
// never part of a Task. Not `required`: `name` is null for a push of no one
// and `userId` is null when the name matched no single Linear user, and
// Mongoose's required check refuses null (and an empty string), so the
// repository checks what it reads instead.
const linearAssigneeMatchSchema = new Schema(
  {
    name: { type: String },
    userId: { type: String },
    // The issue's version in the answer to that push: the match says what
    // Linear holds only while no later version of the assignee is known.
    at: { type: Date },
  },
  { _id: false },
);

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
    mondayLinkClaim: { type: trackerLinkClaimSchema, default: undefined },
    linearLinkClaim: { type: trackerLinkClaimSchema, default: undefined },
    linearAssignee: { type: linearAssigneeMatchSchema, default: undefined },
    // Moves on with every write that changes `status`, the repository's and
    // any other; absent reads as 0.
    statusRevision: { type: Number },
    // The status revision whose status each tracker holds as far as AgencyOS
    // knows: the last push to it sent that status and the tracker carried it
    // out (written with that push's finish or link), or the tracker reported a
    // status AgencyOS has no equivalent for while the Task's status stood at
    // that revision (written by a hold). Like the revision itself, never part
    // of a Task.
    mondayStatusRevision: { type: Number },
    linearStatusRevision: { type: Number },
    // Linear's own version of the linked issue (its updatedAt) from the answer
    // to the newest push Linear carried out whose answer showed the Task's
    // assignee and status as sent. Written only with that push's finish (only
    // forward) or link, read only by Linear's webhook, and never part of a
    // Task. Absent means unknown.
    linearSeenAt: { type: Date },
    // Per field, the newest version of the linked issue at which AgencyOS
    // knows Linear's value of it: from a push's answer that showed the Task's
    // value, or from a report Linear's webhook applied, held or found the Task
    // already holding. Only forward, except that a link to a new issue
    // replaces them. Never part of a Task; absent means unknown.
    linearStatusSeenAt: { type: Date },
    linearAssigneeSeenAt: { type: Date },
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
