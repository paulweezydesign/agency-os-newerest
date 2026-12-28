import { ensureModelIndexes } from "@/lib/db/ensure-model-indexes";
import type { JobPatch, JobRepository, JobUpdateGuard } from "./job-repository";
import { getJobModel, type JobDocument } from "./job-model";
import { jobSchema, type Job } from "./schemas";

const OBJECT_ID = /^[a-f\d]{24}$/i;

const toJob = (doc: JobDocument): Job =>
  jobSchema.parse({
    id: doc._id.toString(),
    tenantId: doc.tenantId,
    projectId: doc.projectId,
    description: doc.description,
    requestKey: doc.requestKey ?? null,
    state: doc.state,
    startedBy: doc.startedBy,
    runId: doc.runId ?? null,
    briefArtifactId: doc.briefArtifactId ?? null,
    sowArtifactId: doc.sowArtifactId ?? null,
    plannedTasks: doc.plannedTasks
      ? doc.plannedTasks.map((task, index) => ({
          // Jobs saved before structured plans keep a stable derived id and
          // their original description as the only known completion detail.
          id: task.id ?? `task-${index + 1}`,
          phase: task.phase ?? "Delivery",
          title: task.title,
          description: task.description ?? "",
          dependsOn: [...(task.dependsOn ?? [])],
          acceptanceCriteria: [...(task.acceptanceCriteria ?? (task.description ? [task.description] : []))],
          assignee: task.assignee ?? null,
        }))
      : null,
    taskIds: [...(doc.taskIds ?? [])],
    decision: doc.decision
      ? {
          decision: doc.decision.decision,
          decidedBy: doc.decision.decidedBy,
          decidedAt: doc.decision.decidedAt.toISOString(),
        }
      : null,
    error: doc.error ?? null,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  });

const toUpdate = (patch: JobPatch): Record<string, unknown> => {
  const { decision, ...rest } = patch;
  return {
    ...rest,
    ...(decision === undefined
      ? {}
      : { decision: decision ? { ...decision, decidedAt: new Date(decision.decidedAt) } : null }),
  };
};

const toFilter = (tenantId: string, id: string, guard?: JobUpdateGuard) => ({
  _id: id,
  tenantId,
  ...(guard?.states ? { state: { $in: [...guard.states] } } : {}),
  ...Object.fromEntries((guard?.unset ?? []).map((field) => [field, null])),
});

const isDuplicateKey = (error: unknown) =>
  typeof error === "object" && error !== null && (error as { code?: unknown }).code === 11000;

export const createMongooseJobRepository = (): JobRepository => ({
  create: async (input) => {
    const model = getJobModel();
    await ensureModelIndexes(model);
    try {
      const doc = await model.create({ ...input, state: "queued" });
      return { job: toJob(doc.toObject()), created: true };
    } catch (error) {
      if (input.requestKey && isDuplicateKey(error)) {
        const existing = await model
          .findOne({ tenantId: input.tenantId, requestKey: input.requestKey })
          .lean<JobDocument>()
          .exec();
        if (existing) return { job: toJob(existing), created: false };
      }
      throw error;
    }
  },
  getByTenantAndId: async (tenantId, id) => {
    if (!OBJECT_ID.test(id)) return null;
    const doc = await getJobModel().findOne({ _id: id, tenantId }).lean<JobDocument>().exec();
    return doc ? toJob(doc) : null;
  },
  listByProject: async (tenantId, projectId, limit) => {
    const docs = await getJobModel()
      .find({ tenantId, projectId })
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean<JobDocument[]>()
      .exec();
    return docs.map(toJob);
  },
  update: async (tenantId, id, patch, guard) => {
    if (!OBJECT_ID.test(id)) return null;
    const doc = await getJobModel()
      .findOneAndUpdate(toFilter(tenantId, id, guard), { $set: toUpdate(patch) }, { returnDocument: "after", runValidators: true })
      .lean<JobDocument>()
      .exec();
    return doc ? toJob(doc) : null;
  },
});
