import {
  TRACKER_LINK_CLAIM_TTL_MS,
  type LinearAssigneeMatch,
  type TaskCreateRecord,
  type TaskRepository,
  type TaskUpdateRecord,
  type TrackerLinkField,
} from "./task-repository";
import { getTaskModel } from "./task-model";
import type { Task, TaskStatus } from "./schemas";

const toTask = (doc: {
  _id: { toString: () => string };
  tenantId: string;
  projectId: string;
  title: string;
  description: string;
  status: TaskStatus;
  assignee?: string | null;
  mondayItemId?: string | null;
  linearIssueId?: string | null;
  createdAt: Date;
  updatedAt: Date;
}): Task => ({
  id: doc._id.toString(),
  tenantId: doc.tenantId,
  projectId: doc.projectId,
  title: doc.title,
  description: doc.description,
  status: doc.status,
  assignee: doc.assignee ?? null,
  mondayItemId: doc.mondayItemId ?? null,
  linearIssueId: doc.linearIssueId ?? null,
  createdAt: doc.createdAt.toISOString(),
  updatedAt: doc.updatedAt.toISOString(),
});

const OBJECT_ID = /^[a-f\d]{24}$/i;

// A claim is not a change to the Task, so taking, marking or finishing one
// leaves `updatedAt` alone (`timestamps: false`).
const CLAIM_PATHS: Record<TrackerLinkField, "mondayLinkClaim" | "linearLinkClaim"> = {
  mondayItemId: "mondayLinkClaim",
  linearIssueId: "linearLinkClaim",
};

type ClaimDrop = { $set?: Record<string, unknown>; $unset: Record<string, 1> };

/**
 * Adds the Linear assignee match to the update that drops a push's claim, so
 * both land in one atomic write: saved, forgotten for null, or left as stored
 * when it is not given.
 */
const withLinearAssignee = (update: ClaimDrop, match: LinearAssigneeMatch | null | undefined): ClaimDrop => {
  if (match === undefined) return update;
  if (match === null) return { ...update, $unset: { ...update.$unset, linearAssignee: 1 } };
  return { ...update, $set: { ...update.$set, linearAssignee: { name: match.name, userId: match.userId } } };
};

export const createMongooseTaskRepository = (): TaskRepository => ({
  create: async (input: TaskCreateRecord) => {
    const model = getTaskModel();
    const doc = await model.create({
      ...input,
      assignee: input.assignee,
      mondayItemId: input.mondayItemId ?? null,
      linearIssueId: input.linearIssueId ?? null,
    });
    return toTask(doc);
  },
  listByTenantAndProject: async (tenantId, projectId) => {
    const model = getTaskModel();
    const docs = await model
      .find({ tenantId, projectId })
      .sort({ createdAt: -1 })
      .exec();
    return docs.map(toTask);
  },
  getByTenantAndId: async (tenantId, id) => {
    const model = getTaskModel();
    if (!OBJECT_ID.test(id)) {
      return null;
    }
    const doc = await model.findOne({ _id: id, tenantId }).exec();
    return doc ? toTask(doc) : null;
  },
  getByMondayItemId: async (mondayItemId) => {
    const model = getTaskModel();
    const doc = await model.findOne({ mondayItemId }).exec();
    return doc ? toTask(doc) : null;
  },
  getByLinearIssueId: async (linearIssueId) => {
    const model = getTaskModel();
    const doc = await model.findOne({ linearIssueId }).exec();
    return doc ? toTask(doc) : null;
  },
  updateByTenantAndId: async (tenantId, id, patch: TaskUpdateRecord) => {
    const model = getTaskModel();
    if (!OBJECT_ID.test(id)) {
      return null;
    }
    const doc = await model
      .findOneAndUpdate({ _id: id, tenantId }, { $set: patch }, { returnDocument: "after" })
      .exec();
    return doc ? toTask(doc) : null;
  },
  claimTrackerPush: async (tenantId, id, field, { token, now }) => {
    if (!OBJECT_ID.test(id)) {
      return null;
    }
    const claim = CLAIM_PATHS[field];
    // One atomic compare-and-set: no other push holds a live claim. `null`
    // also matches a missing claim. The new claim replaces an expired one
    // whole, its mark included.
    const doc = await getTaskModel()
      .findOneAndUpdate(
        {
          _id: id,
          tenantId,
          $or: [
            { [claim]: null },
            { [`${claim}.at`]: { $lte: new Date(now.getTime() - TRACKER_LINK_CLAIM_TTL_MS) } },
          ],
        },
        { $set: { [claim]: { token, at: now } } },
        { returnDocument: "after", timestamps: false },
      )
      .exec();
    return doc ? toTask(doc) : null;
  },
  markTrackerPushPending: async (tenantId, id, field, now) => {
    if (!OBJECT_ID.test(id)) {
      return null;
    }
    const claim = CLAIM_PATHS[field];
    const doc = await getTaskModel()
      .findOneAndUpdate(
        {
          _id: id,
          tenantId,
          [`${claim}.at`]: { $gt: new Date(now.getTime() - TRACKER_LINK_CLAIM_TTL_MS) },
        },
        { $set: { [`${claim}.pending`]: true } },
        { returnDocument: "after", timestamps: false },
      )
      .exec();
    return doc?.[claim]?.at ?? null;
  },
  finishTrackerPush: async (tenantId, id, field, token, linearAssignee) => {
    if (!OBJECT_ID.test(id)) {
      return null;
    }
    const claim = CLAIM_PATHS[field];
    // The document as it was just before the claim was dropped: the Task's
    // own fields are the same after, and the claim still shows its mark.
    const doc = await getTaskModel()
      .findOneAndUpdate(
        { _id: id, tenantId, [`${claim}.token`]: token },
        withLinearAssignee({ $unset: { [claim]: 1 } }, linearAssignee),
        { returnDocument: "before", timestamps: false },
      )
      .exec();
    return doc ? { task: toTask(doc), pending: doc[claim]?.pending === true } : null;
  },
  completeTrackerLink: async (tenantId, id, field, token, link, linearAssignee) => {
    if (!OBJECT_ID.test(id)) {
      return null;
    }
    const claim = CLAIM_PATHS[field];
    const doc = await getTaskModel()
      .findOneAndUpdate(
        { _id: id, tenantId, [`${claim}.token`]: token },
        withLinearAssignee({ $set: { [field]: link }, $unset: { [claim]: 1 } }, linearAssignee),
        { returnDocument: "after" },
      )
      .exec();
    return doc ? toTask(doc) : null;
  },
  getLinearAssigneeMatch: async (tenantId, id) => {
    if (!OBJECT_ID.test(id)) {
      return null;
    }
    // https://mongoosejs.com/docs/tutorials/lean.html
    const doc = await getTaskModel()
      .findOne({ _id: id, tenantId })
      .select({ linearAssignee: 1 })
      .lean()
      .exec();
    const match = doc?.linearAssignee;
    // A match missing either part is not known.
    return typeof match?.name === "string" && (match.userId === null || typeof match.userId === "string")
      ? { name: match.name, userId: match.userId }
      : null;
  },
});
