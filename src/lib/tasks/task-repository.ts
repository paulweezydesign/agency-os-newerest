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

/** A push's claim, dropped: the Task as stored then, and whether another push gave way to it. */
export type FinishedTrackerPush = {
  task: Task;
  pending: boolean;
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
  updateByTenantAndId: (
    tenantId: string,
    id: string,
    patch: TaskUpdateRecord,
  ) => Promise<Task | null>;
  /**
   * Claims the right to push the Task to one tracker, so one push at a time
   * reaches it. Answers the Task as stored now, which the push sends and
   * chooses between update and create from. A new claim carries no pending
   * mark. Null when another push holds a claim younger than
   * TRACKER_LINK_CLAIM_TTL_MS, or the Task is not found.
   */
  claimTrackerPush: (
    tenantId: string,
    id: string,
    field: TrackerLinkField,
    claim: TrackerPushClaim,
  ) => Promise<Task | null>;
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
   * longer holds.
   */
  finishTrackerPush: (
    tenantId: string,
    id: string,
    field: TrackerLinkField,
    token: string,
  ) => Promise<FinishedTrackerPush | null>;
  /**
   * Saves the link and drops the claim, its mark included, while the claim
   * `token` still holds. Returns the Task as stored then, with every save
   * made in the meantime.
   */
  completeTrackerLink: (
    tenantId: string,
    id: string,
    field: TrackerLinkField,
    token: string,
    link: string,
  ) => Promise<Task | null>;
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
  const claimKey = (id: string, field: TrackerLinkField) => `${id}:${field}`;
  const find = (tenantId: string, id: string) =>
    tasks.findIndex((task) => task.tenantId === tenantId && task.id === id);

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
    updateByTenantAndId: async (tenantId, id, patch) => {
      const index = find(tenantId, id);
      if (index < 0) {
        return null;
      }

      const current = tasks[index]!;
      const updated: Task = {
        ...current,
        ...patch,
        updatedAt: new Date().toISOString(),
      };
      tasks[index] = updated;
      return updated;
    },
    claimTrackerPush: async (tenantId, id, field, { token, now }) => {
      const task = tasks[find(tenantId, id)];
      const key = claimKey(id, field);
      if (!task || liveClaim(claims.get(key), now)) return null;
      claims.set(key, { token, at: now, pending: false });
      return task;
    },
    markTrackerPushPending: async (tenantId, id, field, now) => {
      const key = claimKey(id, field);
      const claim = liveClaim(claims.get(key), now);
      if (find(tenantId, id) < 0 || !claim) return null;
      claims.set(key, { ...claim, pending: true });
      return claim.at;
    },
    finishTrackerPush: async (tenantId, id, field, token) => {
      const index = find(tenantId, id);
      const key = claimKey(id, field);
      const claim = claims.get(key);
      if (index < 0 || claim?.token !== token) return null;
      claims.delete(key);
      return { task: tasks[index]!, pending: claim.pending };
    },
    completeTrackerLink: async (tenantId, id, field, token, link) => {
      const index = find(tenantId, id);
      const key = claimKey(id, field);
      if (index < 0 || claims.get(key)?.token !== token) return null;
      claims.delete(key);
      const updated: Task = {
        ...tasks[index]!,
        [field]: link,
        updatedAt: new Date().toISOString(),
      };
      tasks[index] = updated;
      return updated;
    },
  };
};
