import { randomUUID } from "node:crypto";
import type { Task, TaskStatus } from "./schemas";

export type TaskCreateRecord = {
  tenantId: string;
  projectId: string;
  title: string;
  description: string;
  status: TaskStatus;
  assignee: string | null;
  mondayItemId?: string | null;
  linearIssueId?: string | null;
};

export type TaskUpdateRecord = {
  title?: string;
  description?: string;
  status?: TaskStatus;
  assignee?: string | null;
  mondayItemId?: string | null;
  linearIssueId?: string | null;
};

/** The Task field that links it to a record in a tracker. */
export type TrackerLinkField = "mondayItemId" | "linearIssueId";

export type TrackerPushClaim = {
  token: string;
  now: Date;
};

/**
 * A push's claim as taken: the Task as stored then, and where its status
 * stands with the tracker. Only `task` is part of the Task.
 */
export type ClaimedTrackerPush = {
  task: Task;
  /**
   * Moves on with every write that changes the Task's status, so a status
   * changed and changed back reads as changed. A push that sent `task.status`
   * and that the tracker carried out passes it to finishTrackerPush or
   * completeTrackerLink, which keep it for that tracker. holdTrackerStatus
   * keeps it for a tracker that reported a status AgencyOS has no equivalent
   * for.
   */
  statusRevision: number;
  /**
   * True when the tracker holds the Task's status at statusRevision as far as
   * AgencyOS knows: a push the tracker carried out sent it, or the tracker
   * reported a status AgencyOS has no equivalent for while the Task's status
   * stood at statusRevision. The push then leaves the tracker's status as it
   * is, which keeps such a status. False otherwise: the status changed since,
   * a push that sent an older status finished after the hold and kept its own
   * revision in its place, or nothing is kept for this tracker. A status the
   * tracker reported that AgencyOS maps keeps nothing, because the report can
   * be older than what the tracker holds, so the next push sends the status.
   */
  statusMirrored: boolean;
};

/**
 * The Task's status and its status revision, with the status revision kept
 * for one tracker, as a webhook handler reads them before it reads that
 * tracker, to hold a status AgencyOS has no equivalent for.
 */
export type TaskStatusRevision = {
  status: TaskStatus;
  statusRevision: number;
  /** Null when nothing is kept for the tracker. */
  keptRevision: number | null;
};

/** A push's claim, dropped: the Task as stored then, and whether another push gave way to it. */
export type FinishedTrackerPush = {
  task: Task;
  pending: boolean;
};

/**
 * The Linear user that the last push to Linear matched the Task's assignee
 * to. Stored with the Task but never part of it: only the Linear webhook
 * reads it, through getLinearAssigneeMatch. `name` is the assignee exactly as
 * pushed; `userId` is the one Linear user that name matched, or null when it
 * matched none or several.
 */
export type LinearAssigneeMatch = {
  name: string;
  userId: string | null;
};

/**
 * A change Linear reported for an issue, as its webhook writes it to the
 * Task linked to that issue (updateByTenantAndId, holdTrackerStatus).
 */
export type LinearReport = {
  /** The issue that reported. */
  record: string;
  /** The issue's updatedAt the report carries; null when it carries none AgencyOS can read. */
  version: Date | null;
  /**
   * The report waits for a push of the Task to Linear under way, whose own
   * report it may be. False when no push could keep a version that decides
   * it: it carries none, or the Task's assignee matches no single Linear user.
   */
  waitsForPush: boolean;
  /** When the report is written, for the age of a push's claim. */
  now: Date;
};

/** How the Task stands for a Linear report about to be written: see getLinearReportState. */
export type LinearReportState = {
  /** The Linear issue the Task is linked to, null for none. */
  record: string | null;
  /** A push of the Task to Linear holds a claim younger than TRACKER_LINK_CLAIM_TTL_MS. */
  pushLive: boolean;
  /**
   * The issue's updatedAt from Linear's answer to the newest push it carried
   * out whose answer showed the issue holding the Task's assignee and status
   * as pushed. Stored with the Task but never part of it. Null when none is
   * stored.
   */
  seenAt: Date | null;
  /**
   * The Task's assignee is a name the last push to Linear found no single
   * Linear user for (its saved match), so a push of it keeps no version.
   */
  assigneeUnmatched: boolean;
};

/**
 * How long a claim to push a Task to a tracker holds. While a push whose
 * process stopped still holds one, the Task's later pushes to that tracker
 * give way to it; the first after this takes the claim over.
 */
export const TRACKER_LINK_CLAIM_TTL_MS = 5 * 60_000;

/**
 * Longer than any push runs: Linear's slowest, three reads each tried three
 * times with a 10-second deadline and up to 5 seconds between tries when
 * Linear asks to wait, then one write, takes about 130 seconds. A push that
 * gives way to a claim older than this says in the sync log that its holder
 * may have stopped.
 */
export const TRACKER_PUSH_STALLED_AFTER_MS = 3 * 60_000;

export type TaskRepository = {
  create: (input: TaskCreateRecord) => Promise<Task>;
  listByTenantAndProject: (
    tenantId: string,
    projectId: string,
  ) => Promise<Task[]>;
  getByTenantAndId: (tenantId: string, id: string) => Promise<Task | null>;
  getByMondayItemId: (mondayItemId: string) => Promise<Task | null>;
  getByLinearIssueId: (linearIssueId: string) => Promise<Task | null>;
  /**
   * Saves the patch in one atomic write. A patch that changes the status, as
   * stored when the write applies, moves the Task's status revision on in
   * that write (ClaimedTrackerPush); one that sets the status the Task
   * already has moves no revision. It keeps no revision for any tracker, not
   * even one whose report it applies, so the next push to each tracker sends
   * a changed status. With `linearReport`, the write is made only while the
   * Task is still linked to its issue, no push of the Task to Linear holds a
   * claim younger than TRACKER_LINK_CLAIM_TTL_MS at its `now` (when it waits
   * for one), and, when it carries a version, the version stored for Linear
   * is absent or older; otherwise it answers null, as for a Task not found.
   * It never writes a version.
   */
  updateByTenantAndId: (
    tenantId: string,
    id: string,
    patch: TaskUpdateRecord,
    linearReport?: LinearReport,
  ) => Promise<Task | null>;
  /**
   * What Linear's webhook reads before it writes a report: the issue the Task
   * is linked to, whether a push of the Task to Linear holds a claim younger
   * than TRACKER_LINK_CLAIM_TTL_MS at `now`, the version the last push saved,
   * and whether the Task's assignee is one that push matched to no single
   * Linear user. Null when the Task is not found.
   */
  getLinearReportState: (tenantId: string, id: string, now: Date) => Promise<LinearReportState | null>;
  /**
   * The Task's status as stored now, with its status revision (0 for a Task
   * stored without one) and the status revision kept for the tracker `field`
   * links. Null when the Task is not found.
   */
  getStatusRevision: (
    tenantId: string,
    id: string,
    field: TrackerLinkField,
  ) => Promise<TaskStatusRevision | null>;
  /**
   * Keeps `seen.statusRevision` for the tracker `field` links, whose record
   * `record` reported a status AgencyOS has no equivalent for, so its later
   * pushes leave that status as it is until the Task's status changes. One
   * atomic write, made only while the Task is still linked to `record` and
   * its status, its status revision and the revision kept for that tracker
   * are still `seen`; it changes no Task field and no `updatedAt`. True when
   * it was made; false when the Task is linked to another record (a push
   * replaced a deleted one, and the new record holds the status that push
   * sent) or to none, the status changed since `seen` was read, even to and
   * back, the revision kept for that tracker changed since (a push to it
   * that finished meanwhile may have written over the reported status after
   * the tracker was read), or the Task is not found. A push to that tracker
   * that sent an older status and finishes after the hold keeps its own
   * revision in place of the held one, so the push after it sends the
   * status. Linear's webhook passes `linearReport`: the hold is then made
   * only while no push of the Task to Linear holds a live claim at its `now`
   * (when it waits for one) and, when it carries a version, the version
   * stored for Linear is absent or older.
   */
  holdTrackerStatus: (
    tenantId: string,
    id: string,
    field: TrackerLinkField,
    record: string,
    seen: TaskStatusRevision,
    linearReport?: Omit<LinearReport, "record">,
  ) => Promise<boolean>;
  /**
   * Claims the right to push the Task to one tracker, so one push at a time
   * reaches it. Answers the Task as stored now, which the push sends and
   * chooses between update and create from, with its status revision as read
   * in the same write. A new claim carries no pending mark. Null when another
   * push holds a claim younger than TRACKER_LINK_CLAIM_TTL_MS, or the Task is
   * not found.
   */
  claimTrackerPush: (
    tenantId: string,
    id: string,
    field: TrackerLinkField,
    claim: TrackerPushClaim,
  ) => Promise<ClaimedTrackerPush | null>;
  /**
   * Marks the claim live at `now` as pending: a push gave way to it, so its
   * holder pushes the Task again as stored when it finishes. Answers when that
   * claim was taken; null when no claim is live.
   */
  markTrackerPushPending: (
    tenantId: string,
    id: string,
    field: TrackerLinkField,
    now: Date,
  ) => Promise<Date | null>;
  /**
   * Drops the claim, while `token` still holds it. Answers the Task as stored
   * then and whether the claim was marked pending; null when the token no
   * longer holds. A push to Linear passes `linearAssignee` to save it in the
   * same write, or null to forget the stored match; without it the stored
   * match is left as it is. A push that sent the status its claim answered,
   * and that the tracker carried out, passes that `statusRevision` to keep for
   * this tracker in the same write; without it the kept revision is left as it
   * is. A push to Linear passes `linearSeenAt`, the issue's updatedAt from
   * Linear's answer, to save in the same write when it is later than the one
   * stored; without it the stored version is left as it is. Nothing is saved
   * when the token no longer holds.
   */
  finishTrackerPush: (
    tenantId: string,
    id: string,
    field: TrackerLinkField,
    token: string,
    linearAssignee?: LinearAssigneeMatch | null,
    statusRevision?: number,
    linearSeenAt?: Date,
  ) => Promise<FinishedTrackerPush | null>;
  /**
   * Saves the link and drops the claim, its mark included, while the claim
   * `token` still holds. Returns the Task as stored then, with every save
   * made in the meantime. `linearAssignee` and `statusRevision` are saved in
   * the same write, as for finishTrackerPush. A link to a new Linear issue
   * saves `linearSeenAt` in place of the stored version, or forgets that one
   * when it is not given: a version belongs to the issue it was read from.
   */
  completeTrackerLink: (
    tenantId: string,
    id: string,
    field: TrackerLinkField,
    token: string,
    link: string,
    linearAssignee?: LinearAssigneeMatch | null,
    statusRevision?: number,
    linearSeenAt?: Date,
  ) => Promise<Task | null>;
  /**
   * The match the last push to Linear saved for the Task. Null when none is
   * stored, or the Task is not found.
   */
  getLinearAssigneeMatch: (tenantId: string, id: string) => Promise<LinearAssigneeMatch | null>;
};

type StoredClaim = { token: string; at: Date; pending: boolean };

/** The claim while it is younger than TRACKER_LINK_CLAIM_TTL_MS at `now`. */
const liveClaim = (claim: StoredClaim | undefined, now: Date): StoredClaim | undefined =>
  claim !== undefined && now.getTime() - claim.at.getTime() < TRACKER_LINK_CLAIM_TTL_MS
    ? claim
    : undefined;

export const createInMemoryTaskRepository = (): TaskRepository => {
  const tasks: Task[] = [];
  const claims = new Map<string, StoredClaim>();
  // Kept apart from the Tasks, so no Task ever carries a match, a revision or a version.
  const linearAssignees = new Map<string, LinearAssigneeMatch>();
  const statusRevisions = new Map<string, number>();
  const mirroredStatusRevisions = new Map<string, number>();
  const linearSeenAts = new Map<string, Date>();
  const claimKey = (id: string, field: TrackerLinkField) => `${id}:${field}`;
  const find = (tenantId: string, id: string) =>
    tasks.findIndex((task) => task.tenantId === tenantId && task.id === id);
  const saveLinearAssignee = (id: string, match: LinearAssigneeMatch | null | undefined) => {
    if (match === null) linearAssignees.delete(id);
    else if (match !== undefined) linearAssignees.set(id, { name: match.name, userId: match.userId });
  };
  const saveStatusRevision = (id: string, field: TrackerLinkField, revision: number | undefined) => {
    if (revision !== undefined) mirroredStatusRevisions.set(claimKey(id, field), revision);
  };
  /**
   * A Linear report may be written: no push to Linear is under way at `now`,
   * when it waits for one, and its version is newer.
   */
  const linearReportFits = (id: string, { version, waitsForPush, now }: Omit<LinearReport, "record">) => {
    const seenAt = linearSeenAts.get(id);
    return (
      (!waitsForPush || liveClaim(claims.get(claimKey(id, "linearIssueId")), now) === undefined) &&
      (version === null || seenAt === undefined || seenAt.getTime() < version.getTime())
    );
  };
  const claimed = (task: Task, field: TrackerLinkField): ClaimedTrackerPush => {
    const statusRevision = statusRevisions.get(task.id) ?? 0;
    return {
      task,
      statusRevision,
      statusMirrored: mirroredStatusRevisions.get(claimKey(task.id, field)) === statusRevision,
    };
  };

  return {
    create: async (input) => {
      const now = new Date().toISOString();
      const task: Task = {
        id: randomUUID(),
        tenantId: input.tenantId,
        projectId: input.projectId,
        title: input.title,
        description: input.description,
        status: input.status,
        assignee: input.assignee,
        mondayItemId: input.mondayItemId ?? null,
        linearIssueId: input.linearIssueId ?? null,
        createdAt: now,
        updatedAt: now,
      };
      tasks.push(task);
      return task;
    },
    listByTenantAndProject: async (tenantId, projectId) =>
      tasks.filter(
        (task) => task.tenantId === tenantId && task.projectId === projectId,
      ),
    getByTenantAndId: async (tenantId, id) =>
      tasks.find((task) => task.tenantId === tenantId && task.id === id) ??
      null,
    getByMondayItemId: async (mondayItemId) =>
      tasks.find((task) => task.mondayItemId === mondayItemId) ?? null,
    getByLinearIssueId: async (linearIssueId) =>
      tasks.find((task) => task.linearIssueId === linearIssueId) ?? null,
    updateByTenantAndId: async (tenantId, id, patch, linearReport) => {
      const index = find(tenantId, id);
      if (index < 0) {
        return null;
      }

      const current = tasks[index]!;
      if (
        linearReport !== undefined &&
        (current.linearIssueId !== linearReport.record || !linearReportFits(id, linearReport))
      ) {
        return null;
      }
      if (patch.status !== undefined && patch.status !== current.status) {
        statusRevisions.set(id, (statusRevisions.get(id) ?? 0) + 1);
      }
      const updated: Task = {
        ...current,
        ...patch,
        updatedAt: new Date().toISOString(),
      };
      tasks[index] = updated;
      return updated;
    },
    getStatusRevision: async (tenantId, id, field) => {
      const task = tasks[find(tenantId, id)];
      return task
        ? {
            status: task.status,
            statusRevision: statusRevisions.get(id) ?? 0,
            keptRevision: mirroredStatusRevisions.get(claimKey(id, field)) ?? null,
          }
        : null;
    },
    getLinearReportState: async (tenantId, id, now) => {
      const task = tasks[find(tenantId, id)];
      if (!task) return null;
      const seenAt = linearSeenAts.get(id);
      const match = linearAssignees.get(id);
      return {
        record: task.linearIssueId,
        pushLive: liveClaim(claims.get(claimKey(id, "linearIssueId")), now) !== undefined,
        seenAt: seenAt === undefined ? null : new Date(seenAt),
        assigneeUnmatched: match !== undefined && match.userId === null && match.name === task.assignee,
      };
    },
    holdTrackerStatus: async (tenantId, id, field, record, seen, linearReport) => {
      const task = tasks[find(tenantId, id)];
      if (
        task?.[field] !== record ||
        task.status !== seen.status ||
        (statusRevisions.get(id) ?? 0) !== seen.statusRevision ||
        (mirroredStatusRevisions.get(claimKey(id, field)) ?? null) !== seen.keptRevision ||
        (linearReport !== undefined && !linearReportFits(id, linearReport))
      ) {
        return false;
      }
      saveStatusRevision(id, field, seen.statusRevision);
      return true;
    },
    claimTrackerPush: async (tenantId, id, field, { token, now }) => {
      const task = tasks[find(tenantId, id)];
      const key = claimKey(id, field);
      if (!task || liveClaim(claims.get(key), now)) return null;
      claims.set(key, { token, at: now, pending: false });
      return claimed(task, field);
    },
    markTrackerPushPending: async (tenantId, id, field, now) => {
      const key = claimKey(id, field);
      const claim = liveClaim(claims.get(key), now);
      if (find(tenantId, id) < 0 || !claim) return null;
      claims.set(key, { ...claim, pending: true });
      return claim.at;
    },
    finishTrackerPush: async (tenantId, id, field, token, linearAssignee, statusRevision, linearSeenAt) => {
      const index = find(tenantId, id);
      const key = claimKey(id, field);
      const claim = claims.get(key);
      if (index < 0 || claim?.token !== token) return null;
      claims.delete(key);
      saveLinearAssignee(id, linearAssignee);
      saveStatusRevision(id, field, statusRevision);
      const kept = linearSeenAts.get(id);
      if (field === "linearIssueId" && linearSeenAt !== undefined && (kept === undefined || kept.getTime() < linearSeenAt.getTime())) {
        linearSeenAts.set(id, new Date(linearSeenAt));
      }
      return { task: tasks[index]!, pending: claim.pending };
    },
    completeTrackerLink: async (tenantId, id, field, token, link, linearAssignee, statusRevision, linearSeenAt) => {
      const index = find(tenantId, id);
      const key = claimKey(id, field);
      if (index < 0 || claims.get(key)?.token !== token) return null;
      claims.delete(key);
      saveLinearAssignee(id, linearAssignee);
      saveStatusRevision(id, field, statusRevision);
      if (field === "linearIssueId") {
        if (linearSeenAt === undefined) linearSeenAts.delete(id);
        else linearSeenAts.set(id, new Date(linearSeenAt));
      }
      const updated: Task = {
        ...tasks[index]!,
        [field]: link,
        updatedAt: new Date().toISOString(),
      };
      tasks[index] = updated;
      return updated;
    },
    getLinearAssigneeMatch: async (tenantId, id) => {
      const match = linearAssignees.get(id);
      return find(tenantId, id) < 0 || match === undefined ? null : { ...match };
    },
  };
};
