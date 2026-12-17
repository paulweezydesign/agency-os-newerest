import type { ProjectRepository, ProjectCreateRecord } from "./project-repository";
import { getProjectModel } from "./project-model";
import { creditDepositInputSchema, type Project } from "./schemas";

const toProject = (doc: {
  _id: { toString: () => string };
  tenantId: string;
  clientId: string;
  name: string;
  budget: number;
  spend?: number | null;
  depositTotal?: number | null;
  timelineStart: string;
  timelineEnd: string;
  githubRepo?: string | null;
  createdAt: Date;
}): Project => ({
  id: doc._id.toString(),
  tenantId: doc.tenantId,
  clientId: doc.clientId,
  name: doc.name,
  budget: doc.budget,
  spend: doc.spend ?? 0,
  depositTotal: doc.depositTotal ?? 0,
  timelineStart: doc.timelineStart,
  timelineEnd: doc.timelineEnd,
  githubRepo: doc.githubRepo ?? null,
  createdAt: doc.createdAt.toISOString(),
});

export const createMongooseProjectRepository = (): ProjectRepository => ({
  create: async (input: ProjectCreateRecord) => {
    const model = getProjectModel();
    const doc = await model.create({ ...input, spend: 0, depositTotal: 0 });
    return toProject(doc);
  },
  listByTenantAndClient: async (tenantId, clientId) => {
    const model = getProjectModel();
    const docs = await model
      .find({ tenantId, clientId })
      .sort({ createdAt: -1 })
      .exec();
    return docs.map(toProject);
  },
  getByTenantAndId: async (tenantId, id) => {
    const model = getProjectModel();

    if (!id.match(/^[a-f\d]{24}$/i)) {
      return null;
    }

    const doc = await model.findOne({ _id: id, tenantId }).exec();
    return doc ? toProject(doc) : null;
  },
  addSpendByTenantAndId: async (tenantId, id, amount) => {
    const model = getProjectModel();

    if (!id.match(/^[a-f\d]{24}$/i)) {
      return null;
    }

    // $inc is atomic within one document, so concurrent spends all count:
    // https://www.mongodb.com/docs/manual/reference/operator/update/inc/
    const doc = await model
      .findOneAndUpdate(
        { _id: id, tenantId },
        { $inc: { spend: amount } },
        { returnDocument: "after" },
      )
      .exec();
    return doc ? toProject(doc) : null;
  },
  updateGithubRepoByTenantAndId: async (tenantId, id, githubRepo) => {
    const model = getProjectModel();

    if (!id.match(/^[a-f\d]{24}$/i)) {
      return null;
    }

    const doc = await model
      .findOneAndUpdate({ _id: id, tenantId }, { githubRepo }, { returnDocument: "after" })
      .exec();
    return doc ? toProject(doc) : null;
  },
  creditDepositByTenantAndId: async (tenantId, id, deposit) => {
    const { sessionId, amount } = creditDepositInputSchema.parse(deposit);
    const model = getProjectModel();

    if (!id.match(/^[a-f\d]{24}$/i)) {
      return null;
    }

    // The filter and both changes apply to one document atomically, so of two
    // racing credits of the same session only one matches:
    // https://www.mongodb.com/docs/manual/core/write-operations-atomicity/
    // https://www.mongodb.com/docs/manual/reference/operator/query/ne/
    const credited = await model
      .findOneAndUpdate(
        { _id: id, tenantId, creditedDepositSessionIds: { $ne: sessionId } },
        {
          $inc: { depositTotal: amount },
          $push: { creditedDepositSessionIds: sessionId },
        },
        { returnDocument: "after" },
      )
      .exec();
    if (credited) {
      return { project: toProject(credited), credited: true };
    }

    const doc = await model.findOne({ _id: id, tenantId }).exec();
    return doc ? { project: toProject(doc), credited: false } : null;
  },
  deleteByTenantAndId: async (tenantId, id) => {
    const model = getProjectModel();

    if (!id.match(/^[a-f\d]{24}$/i)) {
      return false;
    }

    const result = await model.deleteOne({ _id: id, tenantId }).exec();
    return result.deletedCount === 1;
  },
});
