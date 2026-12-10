import { ensureModelIndexes } from "@/lib/db/ensure-model-indexes";
import type { UatChecklist } from "./schemas";
import { getUatChecklistModel } from "./uat-checklist-model";
import type { UatRepository } from "./uat-repository";

const toChecklist = (doc: {
  _id: { toString: () => string };
  tenantId: string;
  projectId: string;
  items: Array<{
    _id: { toString: () => string };
    label: string;
    completed: boolean;
    completedBy?: string | null;
    completedAt?: Date | null;
  }>;
  signedOffAt?: Date | null;
  signedOffBy?: string | null;
  createdAt: Date;
}): UatChecklist => ({
  id: doc._id.toString(),
  tenantId: doc.tenantId,
  projectId: doc.projectId,
  items: doc.items.map((item) => ({
    id: item._id.toString(),
    label: item.label,
    completed: item.completed,
    completedBy: item.completedBy ?? undefined,
    completedAt: item.completedAt?.toISOString(),
  })),
  signedOffAt: doc.signedOffAt?.toISOString(),
  signedOffBy: doc.signedOffBy ?? undefined,
  createdAt: doc.createdAt.toISOString(),
});

// Mongoose throws a CastError for an item id that is not an ObjectId.
const isObjectId = (id: string): boolean => /^[a-f\d]{24}$/i.test(id);

// https://www.mongodb.com/docs/manual/reference/error-codes/ (DuplicateKey)
const isDuplicateKeyError = (error: unknown): boolean =>
  (error as { code?: number } | null)?.code === 11000;

// Every write below is one findOneAndUpdate with the state it requires in the
// filter. MongoDB applies a single-document update only while the filter still
// matches, so of two concurrent writes the second one matches nothing.
// https://www.mongodb.com/docs/manual/core/write-operations-atomicity/
// https://mongoosejs.com/docs/api/model.html#Model.findOneAndUpdate()

// A sign-off is stored by setting signedOffAt and nothing ever stores a null,
// so "unsigned" is the absence of the field. $exists is a comparison, not an
// equality clause, which keeps it out of the document an upsert inserts.
// https://www.mongodb.com/docs/manual/reference/operator/query/exists/
// https://www.mongodb.com/docs/manual/reference/method/db.collection.update/#upsert-with-operator-expressions-set
const unsigned = { signedOffAt: { $exists: false } };
const incompleteItem = { completed: { $ne: true } };

export const createMongooseUatRepository = (): UatRepository => ({
  createOrReplaceUnsigned: async ({ tenantId, projectId, labels }) => {
    const model = getUatChecklistModel();
    // Without the unique index two concurrent upserts can each insert a
    // checklist, so wait for the index build before the first upsert.
    // https://www.mongodb.com/docs/manual/reference/method/db.collection.update/#upsert-with-duplicate-values
    await ensureModelIndexes(model);
    // Mongoose gives each item subdocument its own ObjectId.
    // https://mongoosejs.com/docs/subdocs.html#finding-a-subdocument
    const items = labels.map((label) => ({ label, completed: false }));
    const replaceUnsigned = (upsert: boolean) =>
      model
        .findOneAndUpdate(
          { tenantId, projectId, ...unsigned },
          { $set: { items } },
          { upsert, returnDocument: "after", runValidators: true },
        )
        .exec();

    try {
      const doc = await replaceUnsigned(true);
      return doc ? toChecklist(doc) : null;
    } catch (error) {
      if (!isDuplicateKeyError(error)) {
        throw error;
      }
      // The index refused the insert, so a checklist exists that the filter
      // did not match: it is signed off and stays (null), or a concurrent
      // request inserted it a moment ago and it can still be replaced.
      const doc = await replaceUnsigned(false);
      return doc ? toChecklist(doc) : null;
    }
  },
  getByTenantAndProject: async (tenantId, projectId) => {
    const doc = await getUatChecklistModel()
      .findOne({ tenantId, projectId })
      .exec();
    return doc ? toChecklist(doc) : null;
  },
  completeItem: async (tenantId, projectId, { itemId, completedBy }) => {
    if (!isObjectId(itemId)) {
      return null;
    }
    const doc = await getUatChecklistModel()
      .findOneAndUpdate(
        {
          tenantId,
          projectId,
          ...unsigned,
          // The positional $ in the update is the element this $elemMatch
          // selects. items must stay the only array in the filter, and the
          // negation must stay inside the $elemMatch.
          // https://www.mongodb.com/docs/manual/reference/operator/update/positional/
          items: { $elemMatch: { _id: itemId, ...incompleteItem } },
        },
        {
          $set: {
            "items.$.completed": true,
            "items.$.completedBy": completedBy,
            "items.$.completedAt": new Date(),
          },
        },
        { returnDocument: "after" },
      )
      .exec();
    return doc ? toChecklist(doc) : null;
  },
  signOff: async (tenantId, projectId, { signedOffBy }) => {
    const doc = await getUatChecklistModel()
      .findOneAndUpdate(
        {
          tenantId,
          projectId,
          ...unsigned,
          // No item is incomplete, which is to say every item is complete.
          // https://www.mongodb.com/docs/manual/reference/operator/query/nor/
          $nor: [{ items: { $elemMatch: incompleteItem } }],
        },
        { $set: { signedOffAt: new Date(), signedOffBy } },
        { returnDocument: "after" },
      )
      .exec();
    return doc ? toChecklist(doc) : null;
  },
});
