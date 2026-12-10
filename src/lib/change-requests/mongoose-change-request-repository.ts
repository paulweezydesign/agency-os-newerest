import { getChangeRequestModel } from "./change-request-model";
import type { ChangeRequestRepository } from "./change-request-repository";
import type { ChangeRequest } from "./schemas";

const isObjectId = (id: string): boolean => /^[a-f\d]{24}$/i.test(id);

const toChangeRequest = (doc: {
  _id: { toString: () => string };
  tenantId: string;
  projectId: string;
  title: string;
  scopeImpact: string;
  timelineImpact: string;
  budgetImpact: number;
  status: ChangeRequest["status"];
  createdBy: string;
  createdByRole: ChangeRequest["createdByRole"];
  agencyApprovedBy?: string | null;
  clientApprovedBy?: string | null;
  createdAt: Date;
  decidedAt?: Date | null;
}): ChangeRequest => ({
  id: doc._id.toString(),
  tenantId: doc.tenantId,
  projectId: doc.projectId,
  title: doc.title,
  scopeImpact: doc.scopeImpact,
  timelineImpact: doc.timelineImpact,
  budgetImpact: doc.budgetImpact,
  status: doc.status,
  createdBy: doc.createdBy,
  createdByRole: doc.createdByRole,
  agencyApprovedBy: doc.agencyApprovedBy ?? undefined,
  clientApprovedBy: doc.clientApprovedBy ?? undefined,
  createdAt: doc.createdAt.toISOString(),
  decidedAt: doc.decidedAt?.toISOString(),
});

export const createMongooseChangeRequestRepository =
  (): ChangeRequestRepository => ({
    create: async (input) => {
      const doc = await getChangeRequestModel().create(input);
      return toChangeRequest(doc);
    },
    listByProject: async (tenantId, projectId) => {
      const docs = await getChangeRequestModel()
        .find({ tenantId, projectId })
        .sort({ createdAt: 1, _id: 1 })
        .exec();
      return docs.map(toChangeRequest);
    },
    getByTenantAndId: async (tenantId, id) => {
      if (!isObjectId(id)) {
        return null;
      }
      const doc = await getChangeRequestModel()
        .findOne({ _id: id, tenantId })
        .exec();
      return doc ? toChangeRequest(doc) : null;
    },
    update: async (tenantId, id, expected, patch) => {
      if (!isObjectId(id)) {
        return null;
      }
      // This single command is the whole compare-and-set. MongoDB applies the
      // update only while the filter still matches, so of two concurrent
      // decisions the second one matches nothing.
      // https://www.mongodb.com/docs/manual/core/write-operations-atomicity/
      // https://mongoosejs.com/docs/tutorials/findoneandupdate.html
      const doc = await getChangeRequestModel()
        .findOneAndUpdate(
          {
            _id: id,
            tenantId,
            projectId: expected.projectId,
            status: { $in: expected.status },
          },
          {
            // Mongoose leaves undefined values out of $set ("Undefined Values
            // in Updates" on the page above), so those fields keep what is
            // stored.
            $set: {
              status: patch.status,
              agencyApprovedBy: patch.agencyApprovedBy,
              clientApprovedBy: patch.clientApprovedBy,
              decidedAt: patch.decidedAt
                ? new Date(patch.decidedAt)
                : undefined,
            },
          },
          { returnDocument: "after", runValidators: true },
        )
        .exec();
      return doc ? toChangeRequest(doc) : null;
    },
  });
