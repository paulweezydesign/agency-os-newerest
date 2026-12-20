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
  /**
   * For a push to Linear: the match the last push to Linear saved, while it
   * says Linear holds the Task's assignee as claimed: that push sent this
   * assignee, Linear took it (no one, or the one Linear user the name
   * matched), and no version of the issue's assignee later than that push's
   * answer is known. The push then leaves the assignee out, so a change made
   * in Linear meanwhile stays. Null otherwise, and for a push to Monday.com.
   * Null too when this claim replaced an expired one: the push that held it
   * may have sent Linear another assignee without saving what it matched.
   */
  assigneeMirrored: LinearAssigneeMatch | null;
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
 * (through getLinearAssigneeMatch) and the next push to Linear (through its
 * claim) read it. `name` is the assignee exactly as pushed, null for no one;
 * `userId` is the one Linear user that name matched, or null when it matched
 * none or several, or the push assigned no one.
 */
export type LinearAssigneeMatch = {
  name: string | null;
  userId: string | null;
};

/** True when `match` says Linear took `assignee` from AgencyOS: no one, or the one Linear user the name matched. */
export const linearHoldsAssignee = (match: LinearAssigneeMatch, assignee: string | null): boolean =>
  match.name === assignee && (match.name === null || match.userId !== null);

/** The Task fields Linear keeps a version of, each apart from the other. */
export type LinearField = "status" | "assignee";

export const LINEAR_FIELDS: readonly LinearField[] = ["status", "assignee"];

/**
 * Linear's version of an issue (its updatedAt) from the answer to a push
 * Linear carried out: `issue` when the answer shows the issue holding the
 * Task's assignee and status as the push meant them, `status` when it shows
 * the Task's status, and `assignee` when the push sent the assignee and the
 * answer shows it.
 */
export type LinearSeenAt = Partial<Record<"issue" | LinearField, Date>>;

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
  /**
   * Fields the report tells about that the write leaves as they are: the
   * Task already holds Linear's value, or AgencyOS cannot take it.
   * updateByTenantAndId keeps the report's version for them as for the
   * fields it sets.
   */
  known?: LinearField[];
  /**
   * For a report of the assignee: the Linear user the report shows holding
   * the issue, null for no one. updateByTenantAndId then forgets the match
   * the last push to Linear saved unless that match names this user.
   */
  assigneeId?: string | null;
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
   * Per field, the newest version of the issue at which AgencyOS knows
   * Linear's value of it: from the answer to a push that showed the issue
   * holding the Task's value, or from a report the webhook applied, held or
   * found the Task already holding. Stored with the Task but never part of
   * it. Null when none is stored.
   */
  fieldSeenAt: Record<LinearField, Date | null>;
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
   * for one), and, when it carries a version, the version stored for the
   * issue is absent or older, as is the one stored for each field the patch
   * sets; otherwise it answers null, as for a Task not found. Its version is
   * then kept, only forward, for each field the patch sets and each in
   * `known`; the issue's version is never moved. A report of the assignee
   * also forgets the match the last push to Linear saved unless it names the
   * user the report shows (`assigneeId`), so the next push sends the
   * assignee. With `linearReport`, an empty patch changes no Task field and
   * no `updatedAt`.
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
   * than TRACKER_LINK_CLAIM_TTL_MS at `now`, the issue's version the last push
   * saved, the version kept for each field, and whether the Task's assignee is
   * one that push matched to no single Linear user. Null when the Task is not
   * found.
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
   * stored for the issue is absent or older and the one kept for the status
   * is absent or no newer, so the report's own resend holds again; that
   * version is then kept for the status.
   */
  holdTrackerStatus: (
    tenantId: string,
    id: string,
    field: TrackerLinkField,
    record: string,
    seen: TaskStatusRevision,
    linearReport?: Omit<LinearReport, "record" | "known">,
  ) => Promise<boolean>;
  /**
   * Claims the right to push the Task to one tracker, so one push at a time
   * reaches it. Answers the Task as stored now, which the push sends and
   * chooses between update and create from, with its status revision and,
   * for Linear, the assignee Linear holds, as read in the same write. A new
   * claim carries no pending mark. Null when another push holds a claim
   * younger than TRACKER_LINK_CLAIM_TTL_MS, or the Task is not found.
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
   * Linear's answer, to save in the same write for the issue and each field
   * it names, where it is later than the one stored; a version it does not
   * name is left as it is. A match saved with it keeps the assignee's version
   * it names. Nothing is saved when the token no longer holds.
   */
  finishTrackerPush: (
    tenantId: string,
    id: string,
    field: TrackerLinkField,
    token: string,
    linearAssignee?: LinearAssigneeMatch | null,
    statusRevision?: number,
    linearSeenAt?: LinearSeenAt,
  ) => Promise<FinishedTrackerPush | null>;
  /**
   * Saves the link and drops the claim, its mark included, while the claim
   * `token` still holds. Returns the Task as stored then, with every save
   * made in the meantime. `linearAssignee` and `statusRevision` are saved in
   * the same write, as for finishTrackerPush. A link to a new Linear issue
   * saves each version `linearSeenAt` names in place of the stored one, and
   * forgets each it does not name: a version belongs to the issue it was read
   * from.
   */
  completeTrackerLink: (
    tenantId: string,
    id: string,
    field: TrackerLinkField,
    token: string,
    link: string,
    linearAssignee?: LinearAssigneeMatch | null,
    statusRevision?: number,
    linearSeenAt?: LinearSeenAt,
  ) => Promise<Task | null>;
  /**
   * The match the last push to Linear saved for the Task. Null when none is
   * stored, or the Task is not found. A Linear report showing another user
   * than it names forgot it.
   */
  getLinearAssigneeMatch: (tenantId: string, id: string) => Promise<LinearAssigneeMatch | null>;
};

type StoredClaim = { token: string; at: Date; pending: boolean };

const SEEN_AT_KINDS: ReadonlyArray<keyof LinearSeenAt> = ["issue", ...LINEAR_FIELDS];

/** The claim while it is younger than TRACKER_LINK_CLAIM_TTL_MS at `now`. */
const liveClaim = (claim: StoredClaim | undefined, now: Date): StoredClaim | undefined =>
  claim !== undefined && now.getTime() - claim.at.getTime() < TRACKER_LINK_CLAIM_TTL_MS
    ? claim
    : undefined;

export const createInMemoryTaskRepository = (): TaskRepository => {
  const tasks: Task[] = [];
  const claims = new Map<string, StoredClaim>();
  // Kept apart from the Tasks, so no Task ever carries a match, a revision or a version.
  const linearAssignees = new Map<string, LinearAssigneeMatch & { at?: Date }>();
  const statusRevisions = new Map<string, number>();
  const mirroredStatusRevisions = new Map<string, number>();
  // Linear's versions, under `${id}:issue`, `${id}:status` and `${id}:assignee`.
  const linearSeenAts = new Map<string, Date>();
  const claimKey = (id: string, field: TrackerLinkField) => `${id}:${field}`;
  const seenAtKey = (id: string, kind: keyof LinearSeenAt) => `${id}:${kind}`;
  const find = (tenantId: string, id: string) =>
    tasks.findIndex((task) => task.tenantId === tenantId && task.id === id);
  const saveLinearAssignee = (id: string, match: LinearAssigneeMatch | null | undefined, at: Date | undefined) => {
    if (match === null) linearAssignees.delete(id);
    else if (match !== undefined) {
      linearAssignees.set(id, { name: match.name, userId: match.userId, ...(at === undefined ? {} : { at: new Date(at) }) });
    }
  };
  const saveStatusRevision = (id: string, field: TrackerLinkField, revision: number | undefined) => {
    if (revision !== undefined) mirroredStatusRevisions.set(claimKey(id, field), revision);
  };
  const storedSeenAt = (id: string, kind: keyof LinearSeenAt): Date | null => {
    const kept = linearSeenAts.get(seenAtKey(id, kind));
    return kept === undefined ? null : new Date(kept);
  };
  /** Keeps `at` as Linear's version for `kind`, only forward. */
  const keepSeenAt = (id: string, kind: keyof LinearSeenAt, at: Date | undefined) => {
    const kept = storedSeenAt(id, kind);
    if (at !== undefined && (kept === null || kept.getTime() < at.getTime())) {
      linearSeenAts.set(seenAtKey(id, kind), new Date(at));
    }
  };
  const olderThan = (id: string, kind: keyof LinearSeenAt, version: Date) =>
    (storedSeenAt(id, kind)?.getTime() ?? -Infinity) < version.getTime();
  const pushUnderWay = (id: string, now: Date) => liveClaim(claims.get(claimKey(id, "linearIssueId")), now) !== undefined;
  /**
   * A Linear report may be written: no push to Linear is under way at `now`,
   * when it waits for one, and its version is newer than the issue's and
   * than that of each field it sets.
   */
  const linearReportFits = (
    id: string,
    { version, waitsForPush, now }: Omit<LinearReport, "record" | "known">,
    sets: readonly LinearField[],
  ) =>
    (!waitsForPush || !pushUnderWay(id, now)) &&
    (version === null || (olderThan(id, "issue", version) && sets.every((field) => olderThan(id, field, version))));
  const claimed = (task: Task, field: TrackerLinkField, replacedExpired: boolean): ClaimedTrackerPush => {
    const statusRevision = statusRevisions.get(task.id) ?? 0;
    const match = linearAssignees.get(task.id);
    const known = storedSeenAt(task.id, "assignee");
    const current =
      !replacedExpired && match?.at !== undefined && (known === null || known.getTime() <= match.at.getTime());
    return {
      task,
      statusRevision,
      statusMirrored: mirroredStatusRevisions.get(claimKey(task.id, field)) === statusRevision,
      assigneeMirrored:
        field === "linearIssueId" && match !== undefined && current && linearHoldsAssignee(match, task.assignee)
          ? { name: match.name, userId: match.userId }
          : null,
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
      const sets = LINEAR_FIELDS.filter((field) => patch[field] !== undefined);
      if (linearReport !== undefined) {
        if (current.linearIssueId !== linearReport.record || !linearReportFits(id, linearReport, sets)) {
          return null;
        }
        for (const field of [...sets, ...(linearReport.known ?? [])]) {
          keepSeenAt(id, field, linearReport.version ?? undefined);
        }
        if (linearReport.assigneeId !== undefined && linearAssignees.get(id)?.userId !== linearReport.assigneeId) {
          linearAssignees.delete(id);
        }
        if (Object.values(patch).every((value) => value === undefined)) return current;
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
      const match = linearAssignees.get(id);
      return {
        record: task.linearIssueId,
        pushLive: pushUnderWay(id, now),
        seenAt: storedSeenAt(id, "issue"),
        fieldSeenAt: { status: storedSeenAt(id, "status"), assignee: storedSeenAt(id, "assignee") },
        assigneeUnmatched:
          match !== undefined && match.name !== null && match.userId === null && match.name === task.assignee,
      };
    },
    holdTrackerStatus: async (tenantId, id, field, record, seen, linearReport) => {
      const task = tasks[find(tenantId, id)];
      const version = linearReport?.version ?? null;
      if (
        task?.[field] !== record ||
        task.status !== seen.status ||
        (statusRevisions.get(id) ?? 0) !== seen.statusRevision ||
        (mirroredStatusRevisions.get(claimKey(id, field)) ?? null) !== seen.keptRevision ||
        (linearReport !== undefined &&
          (!linearReportFits(id, linearReport, []) ||
            (version !== null && (storedSeenAt(id, "status")?.getTime() ?? -Infinity) > version.getTime())))
      ) {
        return false;
      }
      saveStatusRevision(id, field, seen.statusRevision);
      keepSeenAt(id, "status", version ?? undefined);
      return true;
    },
    claimTrackerPush: async (tenantId, id, field, { token, now }) => {
      const task = tasks[find(tenantId, id)];
      const key = claimKey(id, field);
      const held = claims.get(key);
      if (!task || liveClaim(held, now)) return null;
      claims.set(key, { token, at: now, pending: false });
      return claimed(task, field, held !== undefined);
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
      saveLinearAssignee(id, linearAssignee, linearSeenAt?.assignee);
      saveStatusRevision(id, field, statusRevision);
      if (field === "linearIssueId") {
        for (const kind of SEEN_AT_KINDS) keepSeenAt(id, kind, linearSeenAt?.[kind]);
      }
      return { task: tasks[index]!, pending: claim.pending };
    },
    completeTrackerLink: async (tenantId, id, field, token, link, linearAssignee, statusRevision, linearSeenAt) => {
      const index = find(tenantId, id);
      const key = claimKey(id, field);
      if (index < 0 || claims.get(key)?.token !== token) return null;
      claims.delete(key);
      saveLinearAssignee(id, linearAssignee, linearSeenAt?.assignee);
      saveStatusRevision(id, field, statusRevision);
      if (field === "linearIssueId") {
        for (const kind of SEEN_AT_KINDS) {
          const at = linearSeenAt?.[kind];
          if (at === undefined) linearSeenAts.delete(seenAtKey(id, kind));
          else linearSeenAts.set(seenAtKey(id, kind), new Date(at));
        }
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
      return find(tenantId, id) < 0 || match === undefined ? null : { name: match.name, userId: match.userId };
    },
  };
};
