import { randomUUID } from "node:crypto";
import {
  enqueueWorkerJobInputSchema,
  type EnqueueWorkerJobInput,
  type WorkerJob,
} from "@/contracts/worker-jobs";

export type ClaimWorkerJobOptions = {
  workerId: string;
  leaseMs: number;
  now: Date;
};

export type FailWorkerJobInput = {
  error: string;
  /** When to try again; null makes the failure final. */
  retryAt: Date | null;
  now: Date;
};

/**
 * Where Worker jobs wait. The control plane only enqueues and reads; the
 * worker claims, extends, completes and fails. Every write after the claim
 * names the worker holding the lease, so a worker whose lease expired and
 * was reclaimed cannot overwrite the new holder's outcome.
 */
export type WorkerJobRepository = {
  enqueue: (input: EnqueueWorkerJobInput) => Promise<{ job: WorkerJob; created: boolean }>;
  getById: (tenantId: string, id: string) => Promise<WorkerJob | null>;
  /**
   * Atomically takes the oldest due job: a queued one whose runAfter has
   * passed, or a running one whose lease expired with attempts left.
   */
  claimNext: (options: ClaimWorkerJobOptions) => Promise<WorkerJob | null>;
  /** Pushes the lease out while the handler is still working. Null when the lease was lost. */
  extendLease: (id: string, workerId: string, leaseMs: number, now: Date) => Promise<WorkerJob | null>;
  complete: (id: string, workerId: string, result: unknown, now: Date) => Promise<WorkerJob | null>;
  fail: (id: string, workerId: string, input: FailWorkerJobInput) => Promise<WorkerJob | null>;
  /** Fails running jobs whose lease expired after their last attempt. Returns how many. */
  failAbandoned: (now: Date) => Promise<number>;
};

export const ABANDONED_JOB_ERROR = "The worker stopped before it finished the last attempt.";

/** Validates against the shared contract before anything is stored. */
export const enqueueWorkerJob = async (repository: WorkerJobRepository, input: unknown) =>
  repository.enqueue(enqueueWorkerJobInputSchema.parse(input));

const iso = (date: Date) => date.toISOString();

/** The same rules as the MongoDB repository, for tests and local scenarios. */
export const createInMemoryWorkerJobRepository = (
  clock: () => Date = () => new Date(),
): WorkerJobRepository & { all: () => WorkerJob[] } => {
  const jobs: WorkerJob[] = [];

  const replace = (id: string, patch: Partial<WorkerJob>, now: Date): WorkerJob => {
    const index = jobs.findIndex((job) => job.id === id);
    const next = { ...jobs[index], ...patch, updatedAt: iso(now) };
    jobs[index] = next;
    return structuredClone(next);
  };

  const held = (id: string, workerId: string) =>
    jobs.find((job) => job.id === id && job.state === "running" && job.lockedBy === workerId);

  const isDue = (job: WorkerJob, now: Date) =>
    (job.state === "queued" && Date.parse(job.runAfter) <= now.getTime()) ||
    (job.state === "running" &&
      job.leaseExpiresAt !== null &&
      Date.parse(job.leaseExpiresAt) <= now.getTime() &&
      job.attempts < job.maxAttempts);

  return {
    all: () => structuredClone(jobs),
    enqueue: async (input) => {
      const existing = input.dedupeKey
        ? jobs.find((job) => job.tenantId === input.tenantId && job.dedupeKey === input.dedupeKey)
        : undefined;
      if (existing) return { job: structuredClone(existing), created: false };
      const now = clock();
      const job: WorkerJob = {
        id: randomUUID().replace(/-/g, "").slice(0, 24),
        tenantId: input.tenantId,
        kind: input.kind,
        payload: structuredClone(input.payload),
        state: "queued",
        dedupeKey: input.dedupeKey ?? null,
        attempts: 0,
        maxAttempts: input.maxAttempts,
        runAfter: input.runAfter ?? iso(now),
        lockedBy: null,
        leaseExpiresAt: null,
        result: null,
        error: null,
        finishedAt: null,
        createdAt: iso(now),
        updatedAt: iso(now),
      };
      jobs.push(job);
      return { job: structuredClone(job), created: true };
    },
    getById: async (tenantId, id) => {
      const job = jobs.find((candidate) => candidate.id === id && candidate.tenantId === tenantId);
      return job ? structuredClone(job) : null;
    },
    claimNext: async ({ workerId, leaseMs, now }) => {
      const [job] = jobs
        .filter((candidate) => isDue(candidate, now))
        .sort((a, b) => a.runAfter.localeCompare(b.runAfter) || a.createdAt.localeCompare(b.createdAt));
      if (!job) return null;
      return replace(
        job.id,
        {
          state: "running",
          lockedBy: workerId,
          leaseExpiresAt: iso(new Date(now.getTime() + leaseMs)),
          attempts: job.attempts + 1,
        },
        now,
      );
    },
    extendLease: async (id, workerId, leaseMs, now) =>
      held(id, workerId) ? replace(id, { leaseExpiresAt: iso(new Date(now.getTime() + leaseMs)) }, now) : null,
    complete: async (id, workerId, result, now) =>
      held(id, workerId)
        ? replace(
            id,
            { state: "succeeded", result, error: null, lockedBy: null, leaseExpiresAt: null, finishedAt: iso(now) },
            now,
          )
        : null,
    fail: async (id, workerId, { error, retryAt, now }) =>
      held(id, workerId)
        ? replace(
            id,
            retryAt
              ? { state: "queued", runAfter: iso(retryAt), error, lockedBy: null, leaseExpiresAt: null }
              : { state: "failed", error, lockedBy: null, leaseExpiresAt: null, finishedAt: iso(now) },
            now,
          )
        : null,
    failAbandoned: async (now) => {
      const abandoned = jobs.filter(
        (job) =>
          job.state === "running" &&
          job.leaseExpiresAt !== null &&
          Date.parse(job.leaseExpiresAt) <= now.getTime() &&
          job.attempts >= job.maxAttempts,
      );
      abandoned.forEach((job) =>
        replace(
          job.id,
          { state: "failed", error: ABANDONED_JOB_ERROR, lockedBy: null, leaseExpiresAt: null, finishedAt: iso(now) },
          now,
        ),
      );
      return abandoned.length;
    },
  };
};
