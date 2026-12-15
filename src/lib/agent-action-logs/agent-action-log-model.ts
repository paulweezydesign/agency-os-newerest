import mongoose, { Schema, type InferSchemaType, type Model } from "mongoose";

const agentActionLogSchema = new Schema(
  {
    tenantId: { type: String, required: true, index: true },
    agentName: { type: String, required: true },
    toolName: { type: String, required: true },
    input: { type: Schema.Types.Mixed, required: true },
    output: { type: Schema.Types.Mixed, required: true },
    status: { type: String, required: true, enum: ["success", "error"] },
    correlationId: { type: String, required: true, index: true },
    projectId: { type: String },
    taskId: { type: String },
    clientId: { type: String },
  },
  {
    timestamps: { createdAt: "timestamp", updatedAt: false },
  },
);

// The audit log page reads a tenant's entries newest first, all or for one correlation id.
agentActionLogSchema.index({ tenantId: 1, timestamp: -1, _id: -1 });
agentActionLogSchema.index({ tenantId: 1, correlationId: 1, timestamp: -1, _id: -1 });

export type AgentActionLogDocument = InferSchemaType<
  typeof agentActionLogSchema
> & {
  _id: mongoose.Types.ObjectId;
  timestamp: Date;
};

type AgentActionLogModel = Model<AgentActionLogDocument>;

const modelName = "AgentActionLog";

export const getAgentActionLogModel = (): AgentActionLogModel => {
  const existing = mongoose.models[modelName] as
    | AgentActionLogModel
    | undefined;
  return (
    existing ??
    mongoose.model<AgentActionLogDocument>(modelName, agentActionLogSchema)
  );
};
