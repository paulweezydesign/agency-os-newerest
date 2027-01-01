import mongoose, { Schema, type Model } from "mongoose";
import { WORKER_JOB_KINDS } from "@/contracts/worker-jobs";

const workerJobSchema = new Schema(
  {
    tenantId: { type: String, required: true },
    kind: { type: String, required: true, enum: WORKER_JOB_KINDS },
    payload: { type: Schema.Types.Mixed, required: true },
    state: { type: String, required: true, enum: ["queued", "running", "succeeded", "failed"] },
    dedupeKey: { type: String, default: null },
    attempts: { type: Number, required: true, default: 0 },
    maxAttempts: { type: Number, required: true },
    runAfter: { type: Date, required: true },
    lockedBy: { type: String, default: null },
    leaseExpiresAt: { type: Date, default: null },
    result: { type: Schema.Types.Mixed, default: null },
    error: { type: String, default: null },
    finishedAt: { type: Date, default: null },
  },
  // Mixed payloads and results may be empty objects; keep them as written.
  { timestamps: true, minimize: false },
);

// The claim query: due queued jobs, oldest first.
workerJobSchema.index({ state: 1, runAfter: 1, createdAt: 1 });
// Reclaiming and failing running jobs whose lease expired.
workerJobSchema.index({ state: 1, leaseExpiresAt: 1 });
// One Worker job per tenant and dedupe key.
workerJobSchema.index(
  { tenantId: 1, dedupeKey: 1 },
  { unique: true, partialFilterExpression: { dedupeKey: { $type: "string" } } },
);

export type WorkerJobDocument = {
  _id: mongoose.Types.ObjectId;
  tenantId: string;
  kind: string;
  payload: unknown;
  state: string;
  dedupeKey: string | null;
  attempts: number;
  maxAttempts: number;
  runAfter: Date;
  lockedBy: string | null;
  leaseExpiresAt: Date | null;
  result: unknown;
  error: string | null;
  finishedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

type WorkerJobModel = Model<WorkerJobDocument>;

const modelName = "WorkerJob";

export const getWorkerJobModel = (): WorkerJobModel => {
  const existing = mongoose.models[modelName] as WorkerJobModel | undefined;
  return existing ?? mongoose.model<WorkerJobDocument>(modelName, workerJobSchema);
};
