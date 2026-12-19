import type { UpdateWithAggregationPipeline } from "mongoose";
import {
  LINEAR_FIELDS,
  linearHoldsAssignee,
  TRACKER_LINK_CLAIM_TTL_MS,
  type ClaimedTrackerPush,
  type LinearAssigneeMatch,
  type LinearField,
  type LinearReport,
  type LinearSeenAt,
  type TaskCreateRecord,
  type TaskRepository,
  type TaskUpdateRecord,
  type TrackerLinkField,
} from "./task-repository";
import { getTaskModel, type TaskDocument } from "./task-model";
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

const STATUS_REVISION_PATHS: Record<TrackerLinkField, "mondayStatusRevision" | "linearStatusRevision"> = {
  mondayItemId: "mondayStatusRevision",
  linearIssueId: "linearStatusRevision",
};

const SEEN_AT_PATHS = {
  issue: "linearSeenAt",
  status: "linearStatusSeenAt",
  assignee: "linearAssigneeSeenAt",
} as const satisfies Record<keyof LinearSeenAt, string>;

/** The Linear version at `path` is absent (`null` also matches a missing field) or older than `version`. */
const olderThan = (path: string, version: Date) => ({ $or: [{ [path]: null }, { [path]: { $lt: version } }] });

/** The Linear version at `path` is absent or no newer than `version`. */
const noNewerThan = (path: string, version: Date) => ({ $or: [{ [path]: null }, { [path]: { $lte: version } }] });

/**
 * No push holds a claim to push the Task to `field`'s tracker younger than
 * the claim lifetime at `now`. `null` also matches a missing claim.
 */
const noLiveClaim = (field: TrackerLinkField, now: Date) => {
  const claim = CLAIM_PATHS[field];
  return {
    $or: [{ [claim]: null }, { [`${claim}.at`]: { $lte: new Date(now.getTime() - TRACKER_LINK_CLAIM_TTL_MS) } }],
  };
};

/**
 * What a Linear report's write adds to its filter, so the check and the
 * write are one compare-and-set: no push to Linear is under way, when the
 * report waits for one, and the report is newer than the issue's version
 * stored and than that of each field in `newerFor`, or none is stored, and no
 * older than that of each field in `notOlderFor` (a hold's status, so its own
 * resend holds again). `$and` takes "an array of one or more expressions", so
 * a report with no condition adds none.
 * https://www.mongodb.com/docs/manual/core/write-operations-atomicity/
 * https://www.mongodb.com/docs/manual/reference/operator/query/and/
 */
const linearReportFilter = (
  { version, waitsForPush, now }: Omit<LinearReport, "record" | "known">,
  newerFor: readonly LinearField[],
  notOlderFor: readonly LinearField[] = [],
) => {
  const conditions = [
    ...(waitsForPush ? [noLiveClaim("linearIssueId", now)] : []),
    ...(version === null
      ? []
      : [
          olderThan(SEEN_AT_PATHS.issue, version),
          ...newerFor.map((field) => olderThan(SEEN_AT_PATHS[field], version)),
          ...notOlderFor.map((field) => noNewerThan(SEEN_AT_PATHS[field], version)),
        ]),
  ];
  return conditions.length === 0 ? {} : { $and: conditions };
};

/** The paths of the field versions a Linear report's write keeps: `$max` sets a missing field and compares dates. */
const keptSeenAt = (report: LinearReport | undefined, sets: readonly LinearField[]): Record<string, Date> =>
  report?.version == null
    ? {}
    : Object.fromEntries([...sets, ...(report.known ?? [])].map((field) => [SEEN_AT_PATHS[field], report.version!]));

type ClaimDrop = { $set?: Record<string, unknown>; $unset: Record<string, 1>; $max?: Record<string, Date> };

/**
 * Adds the Linear assignee match to the update that drops a push's claim, so
 * both land in one atomic write: saved with the assignee's version from the
 * push's answer (`at`), forgotten for null, or left as stored when it is not
 * given.
 */
const withLinearAssignee = (
  update: ClaimDrop,
  match: LinearAssigneeMatch | null | undefined,
  at: Date | undefined,
): ClaimDrop => {
  if (match === undefined) return update;
  if (match === null) return { ...update, $unset: { ...update.$unset, linearAssignee: 1 } };
  const saved = { name: match.name, userId: match.userId, ...(at === undefined ? {} : { at }) };
  return { ...update, $set: { ...update.$set, linearAssignee: saved } };
};

/**
 * Adds the status revision a push sent to the update that drops its claim,
 * when it is given, so both land in one atomic write.
 */
const withStatusRevision = (
  update: ClaimDrop,
  field: TrackerLinkField,
  statusRevision: number | undefined,
): ClaimDrop =>
  statusRevision === undefined
    ? update
    : { ...update, $set: { ...update.$set, [STATUS_REVISION_PATHS[field]]: statusRevision } };

/**
 * Adds Linear's versions to the update that drops a push's claim to Linear,
 * so both land in one atomic write. A finish keeps the later of each stored
 * version and the one given: `$max` sets a missing field and compares dates.
 * https://www.mongodb.com/docs/manual/reference/operator/update/max/
 * A link replaces each, or forgets each one not given, because a version
 * belongs to the issue it was read from. A push to Monday.com leaves them alone.
 */
const withLinearSeenAt = (
  update: ClaimDrop,
  field: TrackerLinkField,
  seenAt: LinearSeenAt | undefined,
  write: "finish" | "link",
): ClaimDrop => {
  if (field !== "linearIssueId") return update;
  const given: Record<string, Date> = {};
  const forgotten: Record<string, 1> = {};
  for (const kind of Object.keys(SEEN_AT_PATHS) as Array<keyof LinearSeenAt>) {
    const at = seenAt?.[kind];
    if (at === undefined) forgotten[SEEN_AT_PATHS[kind]] = 1;
    else given[SEEN_AT_PATHS[kind]] = at;
  }
  if (write === "finish") return Object.keys(given).length === 0 ? update : { ...update, $max: given };
  return { ...update, $set: { ...update.$set, ...given }, $unset: { ...update.$unset, ...forgotten } };
};

/**
 * The one write that applies a patch with a status, or a Linear report, as an
 * update pipeline: only a pipeline can compare stored values and set others
 * from that comparison in the same atomic write. When the status changes, the
 * revision moves on; otherwise it stays as it is (a field path to a missing
 * field is the missing value, so an absent revision stays absent). A Linear
 * report's versions are kept with `$max`, which ignores a missing field, and
 * the match the last push saved is removed unless it names the user the
 * report shows. Mongoose does not cast a pipeline, so each value is passed as
 * a literal, which also keeps a value that starts with "$" from being read as
 * a field. With nothing to set, the pipeline is empty and Mongoose only reads
 * the document.
 * https://www.mongodb.com/docs/manual/tutorial/update-documents-with-aggregation-pipeline/
 * https://www.mongodb.com/docs/manual/reference/operator/aggregation/max/
 * https://www.mongodb.com/docs/manual/reference/aggregation-variables/#mongodb-variable-variable.REMOVE
 * https://mongoosejs.com/docs/migrating_to_9.html#update-pipelines-disallowed-by-default
 */
const pipelineUpdate = (
  patch: TaskUpdateRecord,
  report: LinearReport | undefined,
  sets: readonly LinearField[],
): UpdateWithAggregationPipeline => {
  const values = Object.entries(patch).filter(([, value]) => value !== undefined);
  const next = { $add: [{ $ifNull: ["$statusRevision", 0] }, 1] };
  const stage = {
    ...Object.fromEntries(values.map(([path, value]) => [path, { $literal: value }])),
    ...(patch.status === undefined
      ? {}
      : { statusRevision: { $cond: [{ $ne: ["$status", { $literal: patch.status }] }, next, "$statusRevision"] } }),
    ...Object.fromEntries(
      Object.entries(keptSeenAt(report, sets)).map(([path, version]) => [path, { $max: [`$${path}`, { $literal: version }] }]),
    ),
    ...(report?.assigneeId === undefined
      ? {}
      : {
          linearAssignee: {
            $cond: [{ $eq: ["$linearAssignee.userId", { $literal: report.assigneeId }] }, "$linearAssignee", "$$REMOVE"],
          },
        }),
  };
  return Object.keys(stage).length === 0 ? [] : [{ $set: stage }];
};

/** The stored match, when both its parts can be read. */
const readMatch = (match: { name?: string | null; userId?: string | null } | null | undefined): LinearAssigneeMatch | null =>
  match != null &&
  (match.name === null || typeof match.name === "string") &&
  (match.userId === null || typeof match.userId === "string")
    ? { name: match.name, userId: match.userId }
    : null;

/**
 * What a claim answers, from the document as it was just before the claim
 * was taken: it differs only in the claim, and still shows an expired claim
 * the new one replaced.
 */
const claimedPush = (doc: TaskDocument, field: TrackerLinkField): ClaimedTrackerPush => {
  const statusRevision = doc.statusRevision ?? 0;
  const match = field === "linearIssueId" ? readMatch(doc.linearAssignee) : null;
  // The match holds only while no later version of the assignee is known than the push's answer it came from,
  // and no push whose claim expired may have sent Linear another assignee without saving what it matched.
  const at = doc.linearAssignee?.at;
  const known = doc.linearAssigneeSeenAt;
  const current =
    doc[CLAIM_PATHS[field]] == null && at instanceof Date && (known == null || known.getTime() <= at.getTime());
  return {
    task: toTask(doc),
    statusRevision,
    statusMirrored: doc[STATUS_REVISION_PATHS[field]] === statusRevision,
    assigneeMirrored: match !== null && current && linearHoldsAssignee(match, doc.assignee ?? null) ? match : null,
  };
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
  updateByTenantAndId: async (tenantId, id, patch: TaskUpdateRecord, linearReport) => {
    if (!OBJECT_ID.test(id)) {
      return null;
    }
    const sets = LINEAR_FIELDS.filter((field) => patch[field] !== undefined);
    const reported =
      linearReport === undefined ? {} : { linearIssueId: linearReport.record, ...linearReportFilter(linearReport, sets) };
    const pipeline = patch.status !== undefined || linearReport !== undefined;
    const doc = await getTaskModel()
      .findOneAndUpdate(
        { _id: id, tenantId, ...reported },
        pipeline ? pipelineUpdate(patch, linearReport, sets) : { $set: patch },
        {
          returnDocument: "after",
          updatePipeline: pipeline,
          // A Linear report's write that only keeps its versions is no change to the Task.
          timestamps: linearReport === undefined || Object.values(patch).some((value) => value !== undefined),
        },
      )
      .exec();
    return doc ? toTask(doc) : null;
  },
  getLinearReportState: async (tenantId, id, now) => {
    if (!OBJECT_ID.test(id)) {
      return null;
    }
    // https://mongoosejs.com/docs/tutorials/lean.html
    const doc = await getTaskModel()
      .findOne({ _id: id, tenantId })
      .select({
        linearIssueId: 1,
        linearLinkClaim: 1,
        linearSeenAt: 1,
        linearStatusSeenAt: 1,
        linearAssigneeSeenAt: 1,
        assignee: 1,
        linearAssignee: 1,
      })
      .lean()
      .exec();
    if (!doc) return null;
    // Live exactly when noLiveClaim does not match, so this read and a write agree.
    const claim = doc.linearLinkClaim;
    const lapsed = claim?.at instanceof Date && claim.at.getTime() <= now.getTime() - TRACKER_LINK_CLAIM_TTL_MS;
    const match = doc.linearAssignee;
    return {
      record: doc.linearIssueId ?? null,
      pushLive: claim != null && !lapsed,
      seenAt: doc.linearSeenAt ?? null,
      fieldSeenAt: { status: doc.linearStatusSeenAt ?? null, assignee: doc.linearAssigneeSeenAt ?? null },
      // A match missing its name is not known, as for getLinearAssigneeMatch.
      assigneeUnmatched: typeof match?.name === "string" && match.userId === null && match.name === doc.assignee,
    };
  },
  getStatusRevision: async (tenantId, id, field) => {
    if (!OBJECT_ID.test(id)) {
      return null;
    }
    const kept = STATUS_REVISION_PATHS[field];
    // https://mongoosejs.com/docs/tutorials/lean.html
    const doc = await getTaskModel()
      .findOne({ _id: id, tenantId })
      .select({ status: 1, statusRevision: 1, [kept]: 1 })
      .lean()
      .exec();
    return doc
      ? { status: doc.status, statusRevision: doc.statusRevision ?? 0, keptRevision: doc[kept] ?? null }
      : null;
  },
  holdTrackerStatus: async (tenantId, id, field, record, seen, linearReport) => {
    if (!OBJECT_ID.test(id)) {
      return false;
    }
    const kept = STATUS_REVISION_PATHS[field];
    // One compare-and-set on the record that reported and the status,
    // revision and kept revision the handler read, and for a Linear report
    // on Linear's claim and versions; `null` also matches a missing field, so
    // a Task stored without a revision reads as 0 and one with nothing kept
    // as null. A hold is not a change to the Task, so it leaves `updatedAt`
    // alone.
    // https://www.mongodb.com/docs/manual/core/write-operations-atomicity/
    // https://www.mongodb.com/docs/manual/tutorial/query-for-null-fields/
    // https://mongoosejs.com/docs/timestamps.html#disabling-timestamps
    const version = linearReport?.version ?? null;
    const { matchedCount } = await getTaskModel()
      .updateOne(
        {
          _id: id,
          tenantId,
          [field]: record,
          status: seen.status,
          statusRevision: seen.statusRevision === 0 ? { $in: [0, null] } : seen.statusRevision,
          [kept]: seen.keptRevision,
          ...(linearReport === undefined ? {} : linearReportFilter(linearReport, [], ["status"])),
        },
        {
          $set: { [kept]: seen.statusRevision },
          ...(version === null ? {} : { $max: { [SEEN_AT_PATHS.status]: version } }),
        },
        { timestamps: false },
      )
      .exec();
    return matchedCount === 1;
  },
  claimTrackerPush: async (tenantId, id, field, { token, now }) => {
    if (!OBJECT_ID.test(id)) {
      return null;
    }
    const claim = CLAIM_PATHS[field];
    // One atomic compare-and-set: no other push holds a live claim. The new
    // claim replaces an expired one whole, its mark included. The document is
    // answered as it was before, so an expired claim it replaced can be told.
    const doc = await getTaskModel()
      .findOneAndUpdate(
        { _id: id, tenantId, ...noLiveClaim(field, now) },
        { $set: { [claim]: { token, at: now } } },
        { returnDocument: "before", timestamps: false },
      )
      .exec();
    return doc ? claimedPush(doc, field) : null;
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
  finishTrackerPush: async (tenantId, id, field, token, linearAssignee, statusRevision, linearSeenAt) => {
    if (!OBJECT_ID.test(id)) {
      return null;
    }
    const claim = CLAIM_PATHS[field];
    // The document as it was just before the claim was dropped: the Task's
    // own fields are the same after, and the claim still shows its mark.
    const doc = await getTaskModel()
      .findOneAndUpdate(
        { _id: id, tenantId, [`${claim}.token`]: token },
        withLinearSeenAt(
          withStatusRevision(
            withLinearAssignee({ $unset: { [claim]: 1 } }, linearAssignee, linearSeenAt?.assignee),
            field,
            statusRevision,
          ),
          field,
          linearSeenAt,
          "finish",
        ),
        { returnDocument: "before", timestamps: false },
      )
      .exec();
    return doc ? { task: toTask(doc), pending: doc[claim]?.pending === true } : null;
  },
  completeTrackerLink: async (tenantId, id, field, token, link, linearAssignee, statusRevision, linearSeenAt) => {
    if (!OBJECT_ID.test(id)) {
      return null;
    }
    const claim = CLAIM_PATHS[field];
    const doc = await getTaskModel()
      .findOneAndUpdate(
        { _id: id, tenantId, [`${claim}.token`]: token },
        withLinearSeenAt(
          withStatusRevision(
            withLinearAssignee({ $set: { [field]: link }, $unset: { [claim]: 1 } }, linearAssignee, linearSeenAt?.assignee),
            field,
            statusRevision,
          ),
          field,
          linearSeenAt,
          "link",
        ),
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
    // A match missing either part is not known.
    return readMatch(doc?.linearAssignee);
  },
});
