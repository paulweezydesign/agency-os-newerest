import { randomUUID } from "node:crypto";
import type { Job, JobState } from "./schemas";

export type JobCreateRecord = {
  tenantId: string;
  projectId: string;
  description: string;
  requestKey: string | null;
  startedBy: string;
};

/** Fields a step may change. */
export type JobPatch = Partial<
  Pick<Job, "state" | "runId" | "briefArtifactId" | "sowArtifactId" | "plannedTasks" | "taskIds" | "decision" | "error">
>;

/**
 * Conditions an update must meet, checked in the same write so two callers
 * (a retried step, a double-clicked button) can't both win.
 */
export type JobUpdateGuard = {
  /** The Job must be in one of these states. */
  states?: readonly JobState[];
  /** These fields must still be empty. */
  unset?: readonly ("runId" | "briefArtifactId" | "sowArtifactId" | "plannedTasks" | "decision")[];
};

export type JobRepository = {
  /** Returns the existing Job when the tenant already sent this request key. */
  create: (input: JobCreateRecord) => Promise<{ job: Job; created: boolean }>;
  getByTenantAndId: (tenantId: string, id: string) => Promise<Job | null>;
  listByProject: (tenantId: string, projectId: string, limit: number) => Promise<Job[]>;
  /** Null when the Job is missing or the guard failed. */
  update: (tenantId: string, id: string, patch: JobPatch, guard?: JobUpdateGuard) => Promise<Job | null>;
};

const meetsGuard = (job: Job, guard?: JobUpdateGuard): boolean => {
  if (guard?.states && !guard.states.includes(job.state)) return false;
  return (guard?.unset ?? []).every((field) => job[field] === null);
};

export const createInMemoryJobRepository = (): JobRepository => {
  const jobs: Job[] = [];
  let clock = 0;
  // Strictly increasing, so ordering by time is stable in tests.
  const now = () => new Date(Date.UTC(2026, 0, 1) + clock++).toISOString();

  return {
    create: async (input) => {
      if (input.requestKey) {
        const existing = jobs.find(
          (job) => job.tenantId === input.tenantId && job.requestKey === input.requestKey,
        );
        if (existing) return { job: { ...existing }, created: false };
      }
      const timestamp = now();
      const job: Job = {
        id: randomUUID(),
        ...input,
        state: "queued",
        runId: null,
        briefArtifactId: null,
        sowArtifactId: null,
        plannedTasks: null,
        taskIds: [],
        decision: null,
        error: null,
        createdAt: timestamp,
        updatedAt: timestamp,
      };
      jobs.push(job);
      return { job: { ...job }, created: true };
    },
    getByTenantAndId: async (tenantId, id) => {
      const job = jobs.find((candidate) => candidate.tenantId === tenantId && candidate.id === id);
      return job ? { ...job } : null;
    },
    listByProject: async (tenantId, projectId, limit) =>
      jobs
        .filter((job) => job.tenantId === tenantId && job.projectId === projectId)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, limit)
        .map((job) => ({ ...job })),
    update: async (tenantId, id, patch, guard) => {
      const job = jobs.find((candidate) => candidate.tenantId === tenantId && candidate.id === id);
      if (!job || !meetsGuard(job, guard)) return null;
      Object.assign(job, patch, { updatedAt: now() });
      return { ...job };
    },
  };
};
