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

export type TrackerLinkClaim = {
  /** The link the Task must still hold: null, a stand-in id or a deleted record's id. */
  expected: string | null;
  token: string;
  now: Date;
};

/**
 * How long a claim to create a Task's tracker record holds. A save whose
 * process stopped while creating gives way to the next save after this.
 */
export const TRACKER_LINK_CLAIM_TTL_MS = 5 * 60_000;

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
   * Claims the right to create the Task's record in a tracker, so two saves
   * cannot both create one. Null when the link is no longer `expected` or
   * another save holds a claim younger than TRACKER_LINK_CLAIM_TTL_MS.
   */
  claimTrackerLink: (
    tenantId: string,
    id: string,
    field: TrackerLinkField,
    claim: TrackerLinkClaim,
  ) => Promise<Task | null>;
  /**
   * Saves the link and drops the claim, while the claim `token` still holds.
   * Returns the Task as stored then, with every save made in the meantime.
   */
  completeTrackerLink: (
    tenantId: string,
    id: string,
    field: TrackerLinkField,
    token: string,
    link: string,
  ) => Promise<Task | null>;
  /** Drops the claim `token` without linking, so the next save can create the record. */
  releaseTrackerLink: (
    tenantId: string,
    id: string,
    field: TrackerLinkField,
    token: string,
  ) => Promise<void>;
};

const claimHolds = (
  claim: { token: string; at: Date } | undefined,
  now: Date,
): boolean =>
  claim !== undefined && now.getTime() - claim.at.getTime() < TRACKER_LINK_CLAIM_TTL_MS;

export const createInMemoryTaskRepository = (): TaskRepository => {
  const tasks: Task[] = [];
  const claims = new Map<string, { token: string; at: Date }>();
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
    claimTrackerLink: async (tenantId, id, field, { expected, token, now }) => {
      const task = tasks[find(tenantId, id)];
      const key = claimKey(id, field);
      if (!task || task[field] !== expected || claimHolds(claims.get(key), now)) {
        return null;
      }
      claims.set(key, { token, at: now });
      return task;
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
    releaseTrackerLink: async (tenantId, id, field, token) => {
      const key = claimKey(id, field);
      if (find(tenantId, id) >= 0 && claims.get(key)?.token === token) {
        claims.delete(key);
      }
    },
  };
};
