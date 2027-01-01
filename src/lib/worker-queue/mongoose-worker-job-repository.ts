import { ensureModelIndexes } from "@/lib/db/ensure-model-indexes";
import { workerJobSchema, type WorkerJob } from "@/contracts/worker-jobs";
import { getWorkerJobModel, type WorkerJobDocument } from "./worker-job-model";
import { ABANDONED_JOB_ERROR, type WorkerJobRepository } from "./worker-job-repository";

const OBJECT_ID = /^[a-f\d]{24}$/i;

const isoOrNull = (date: Date | null | undefined) => (date ? date.toISOString() : null);

const toWorkerJob = (doc: WorkerJobDocument): WorkerJob =>
  workerJobSchema.parse({
    id: doc._id.toString(),
    tenantId: doc.tenantId,
    kind: doc.kind,
    payload: doc.payload,
    state: doc.state,
    dedupeKey: doc.dedupeKey ?? null,
    attempts: doc.attempts,
    maxAttempts: doc.maxAttempts,
    runAfter: doc.runAfter.toISOString(),
    lockedBy: doc.lockedBy ?? null,
    leaseExpiresAt: isoOrNull(doc.leaseExpiresAt),
    result: doc.result ?? null,
    error: doc.error ?? null,
    finishedAt: isoOrNull(doc.finishedAt),
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  });

const isDuplicateKey = (error: unknown) =>
  typeof error === "object" && error !== null && (error as { code?: unknown }).code === 11000;

const RELEASED = { lockedBy: null, leaseExpiresAt: null };

/** Updates a job only while this worker still holds its lease. */
const updateHeld = async (id: string, workerId: string, set: Record<string, unknown>) => {
  if (!OBJECT_ID.test(id)) return null;
  const doc = await getWorkerJobModel()
    .findOneAndUpdate({ _id: id, state: "running", lockedBy: workerId }, { $set: set }, { returnDocument: "after" })
    .lean<WorkerJobDocument>()
    .exec();
  return doc ? toWorkerJob(doc) : null;
};

export const createMongooseWorkerJobRepository = (): WorkerJobRepository => ({
  enqueue: async (input) => {
    const model = getWorkerJobModel();
    await ensureModelIndexes(model);
    try {
      const doc = await model.create({
        tenantId: input.tenantId,
        kind: input.kind,
        payload: input.payload,
        state: "queued",
        dedupeKey: input.dedupeKey ?? null,
        maxAttempts: input.maxAttempts,
        runAfter: input.runAfter ? new Date(input.runAfter) : new Date(),
      });
      return { job: toWorkerJob(doc.toObject()), created: true };
    } catch (error) {
      if (input.dedupeKey && isDuplicateKey(error)) {
        const existing = await model
          .findOne({ tenantId: input.tenantId, dedupeKey: input.dedupeKey })
          .lean<WorkerJobDocument>()
          .exec();
        if (existing) return { job: toWorkerJob(existing), created: false };
      }
      throw error;
    }
  },
  getById: async (tenantId, id) => {
    if (!OBJECT_ID.test(id)) return null;
    const doc = await getWorkerJobModel().findOne({ _id: id, tenantId }).lean<WorkerJobDocument>().exec();
    return doc ? toWorkerJob(doc) : null;
  },
  claimNext: async ({ workerId, leaseMs, now }) => {
    const model = getWorkerJobModel();
    await ensureModelIndexes(model);
    // One findOneAndUpdate, so two workers can never claim the same job.
    const doc = await model
      .findOneAndUpdate(
        {
          $or: [
            { state: "queued", runAfter: { $lte: now } },
            { state: "running", leaseExpiresAt: { $lte: now }, $expr: { $lt: ["$attempts", "$maxAttempts"] } },
          ],
        },
        {
          $set: { state: "running", lockedBy: workerId, leaseExpiresAt: new Date(now.getTime() + leaseMs) },
          $inc: { attempts: 1 },
        },
        { sort: { runAfter: 1, createdAt: 1 }, returnDocument: "after" },
      )
      .lean<WorkerJobDocument>()
      .exec();
    return doc ? toWorkerJob(doc) : null;
  },
  extendLease: (id, workerId, leaseMs, now) =>
    updateHeld(id, workerId, { leaseExpiresAt: new Date(now.getTime() + leaseMs) }),
  complete: (id, workerId, result, now) =>
    updateHeld(id, workerId, { state: "succeeded", result, error: null, finishedAt: now, ...RELEASED }),
  fail: (id, workerId, { error, retryAt, now }) =>
    updateHeld(
      id,
      workerId,
      retryAt
        ? { state: "queued", runAfter: retryAt, error, ...RELEASED }
        : { state: "failed", error, finishedAt: now, ...RELEASED },
    ),
  failAbandoned: async (now) => {
    const { modifiedCount } = await getWorkerJobModel()
      .updateMany(
        { state: "running", leaseExpiresAt: { $lte: now }, $expr: { $gte: ["$attempts", "$maxAttempts"] } },
        { $set: { state: "failed", error: ABANDONED_JOB_ERROR, finishedAt: now, ...RELEASED } },
      )
      .exec();
    return modifiedCount;
  },
});
