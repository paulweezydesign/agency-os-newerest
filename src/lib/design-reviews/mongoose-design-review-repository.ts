import { getDesignReviewModel } from "./design-review-model";
import type { DesignReviewRepository } from "./design-review-repository";
import type { DesignReview } from "./schemas";

const isObjectId = (id: string): boolean => /^[a-f\d]{24}$/i.test(id);

const toDesignReview = (doc: {
  _id: { toString: () => string };
  tenantId: string;
  projectId: string;
  title: string;
  assetUrl: string;
  figmaUrl?: string | null;
  figmaFileKey?: string | null;
  figmaFileName?: string | null;
  notes?: string | null;
  annotation?: string | null;
  status: DesignReview["status"];
  decidedBy?: string | null;
  createdAt: Date;
  decidedAt?: Date | null;
}): DesignReview => ({
  id: doc._id.toString(),
  tenantId: doc.tenantId,
  projectId: doc.projectId,
  title: doc.title,
  assetUrl: doc.assetUrl,
  figmaUrl: doc.figmaUrl ?? undefined,
  figmaFileKey: doc.figmaFileKey ?? undefined,
  figmaFileName: doc.figmaFileName ?? undefined,
  notes: doc.notes ?? undefined,
  annotation: doc.annotation ?? undefined,
  status: doc.status,
  decidedBy: doc.decidedBy ?? undefined,
  createdAt: doc.createdAt.toISOString(),
  decidedAt: doc.decidedAt?.toISOString(),
});

export const createMongooseDesignReviewRepository =
  (): DesignReviewRepository => ({
    create: async (input) => {
      const doc = await getDesignReviewModel().create({
        ...input,
        status: "pending",
      });
      return toDesignReview(doc);
    },
    listByProject: async (tenantId, projectId) => {
      const docs = await getDesignReviewModel()
        .find({ tenantId, projectId })
        .sort({ createdAt: 1, _id: 1 })
        .exec();
      return docs.map(toDesignReview);
    },
    getByTenantAndId: async (tenantId, id) => {
      if (!isObjectId(id)) {
        return null;
      }
      const doc = await getDesignReviewModel()
        .findOne({ _id: id, tenantId })
        .exec();
      return doc ? toDesignReview(doc) : null;
    },
    update: async (tenantId, id, expectedStatus, patch) => {
      if (!isObjectId(id)) {
        return null;
      }
      const set: Record<string, string | Date> = { status: patch.status };
      if (patch.annotation !== undefined) {
        set.annotation = patch.annotation;
      }
      if (patch.decidedBy !== undefined) {
        set.decidedBy = patch.decidedBy;
      }
      if (patch.decidedAt !== undefined) {
        set.decidedAt = new Date(patch.decidedAt);
      }
      // One findOneAndUpdate is the whole compare-and-set: MongoDB applies the
      // update only while the filter still matches, so of two concurrent
      // decisions the second matches nothing.
      // https://mongoosejs.com/docs/tutorials/findoneandupdate.html#atomic-updates
      // https://www.mongodb.com/docs/manual/core/write-operations-atomicity/
      const doc = await getDesignReviewModel()
        .findOneAndUpdate(
          { _id: id, tenantId, status: { $in: expectedStatus } },
          { $set: set },
          { returnDocument: "after", runValidators: true },
        )
        .exec();
      return doc ? toDesignReview(doc) : null;
    },
  });
