import { z } from "zod";
import {
  workerJobPayloadSchemas,
  workerJobResultSchemas,
  type WorkerJob,
  type WorkerJobKind,
  type WorkerJobPayload,
  type WorkerJobResult,
} from "@/contracts/worker-jobs";
import type { WorkerJobRepository } from "@/lib/worker-queue/worker-job-repository";
import type { WorkerLog } from "./log";

export type WorkerJobContext = {
  job: WorkerJob;
  workerId: string;
  /** Aborted when the worker loses the job's lease or shuts down. */
  signal: AbortSignal;
};

/** One handler per kind in the shared contract; a missing kind is a type error. */
export type WorkerHandlers = {
  [K in WorkerJobKind]: (payload: WorkerJobPayload<K>, context: WorkerJobContext) => Promise<WorkerJobResult<K>>;
};

export type WorkerRunOutcome =
  | { status: "idle" }
  | { status: "succeeded" | "retrying" | "failed" | "lease_lost"; jobId: string; kind: WorkerJobKind };

export type WorkerRunnerOptions = {
  repository: WorkerJobRepository;
  handlers: WorkerHandlers;
  workerId: string;
  leaseMs: number;
  pollIntervalMs: number;
  log: WorkerLog;
  /** Delay before the next attempt after `attempt` failed. */
  retryDelayMs?: (attempt: number) => number;
  now?: () => Date;
};

const ERROR_MAX_LENGTH = 2000;

/** 5s, 10s, 20s ... capped at 5 minutes. */
export const defaultRetryDelayMs = (attempt: number) => Math.min(5_000 * 2 ** (attempt - 1), 300_000);

const describeError = (error: unknown) =>
  (error instanceof z.ZodError
    ? `The result does not match the contract: ${z.prettifyError(error)}`
    : error instanceof Error
      ? error.message
      : String(error)
  ).slice(0, ERROR_MAX_LENGTH);

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });

/**
 * Claims Worker jobs one at a time and runs them. The runner holds no state
 * a restart would lose: a job's attempts, lease and outcome live in the
 * repository, so a worker that dies mid-job leaves it for the next claim
 * once its lease expires.
 */
export const createWorkerRunner = ({
  repository,
  handlers,
  workerId,
  leaseMs,
  pollIntervalMs,
  log,
  retryDelayMs = defaultRetryDelayMs,
  now = () => new Date(),
}: WorkerRunnerOptions) => {
  const shutdown = new AbortController();
  let loop: Promise<void> | null = null;

  const runHandler = async (job: WorkerJob, payload: unknown) => {
    const lease = new AbortController();
    const stopOnShutdown = () => lease.abort();
    shutdown.signal.addEventListener("abort", stopOnShutdown, { once: true });
    // Renew the lease well before it runs out, and stop the handler if it was lost.
    const heartbeat = setInterval(async () => {
      const renewed = await repository.extendLease(job.id, workerId, leaseMs, now()).catch(() => null);
      if (!renewed) lease.abort();
    }, Math.max(Math.floor(leaseMs / 3), 10));
    try {
      const handler = handlers[job.kind] as (payload: unknown, context: WorkerJobContext) => Promise<unknown>;
      const result = await handler(payload, { job, workerId, signal: lease.signal });
      return workerJobResultSchemas[job.kind].parse(result);
    } finally {
      clearInterval(heartbeat);
      shutdown.signal.removeEventListener("abort", stopOnShutdown);
    }
  };

  const runJob = async (job: WorkerJob): Promise<WorkerRunOutcome> => {
    const fields = { jobId: job.id, kind: job.kind, attempt: job.attempts };
    const outcome = (status: Exclude<WorkerRunOutcome["status"], "idle">): WorkerRunOutcome => ({
      status,
      jobId: job.id,
      kind: job.kind,
    });

    const payload = workerJobPayloadSchemas[job.kind].safeParse(job.payload);
    if (!payload.success) {
      // Retrying cannot fix a payload, so this failure is final.
      const error = `The payload does not match the ${job.kind} contract: ${z.prettifyError(payload.error)}`;
      const saved = await repository.fail(job.id, workerId, { error, retryAt: null, now: now() });
      log.error("Worker job refused: invalid payload", fields);
      return outcome(saved ? "failed" : "lease_lost");
    }

    log.info("Worker job started", fields);
    try {
      const result = await runHandler(job, payload.data);
      const saved = await repository.complete(job.id, workerId, result, now());
      if (!saved) {
        log.warn("Worker job finished after its lease was lost; result discarded", fields);
        return outcome("lease_lost");
      }
      log.info("Worker job succeeded", fields);
      return outcome("succeeded");
    } catch (error) {
      const message = describeError(error);
      const retryAt = job.attempts < job.maxAttempts ? new Date(now().getTime() + retryDelayMs(job.attempts)) : null;
      const saved = await repository.fail(job.id, workerId, { error: message, retryAt, now: now() });
      if (!saved) {
        log.warn("Worker job failed after its lease was lost", { ...fields, error: message });
        return outcome("lease_lost");
      }
      log.warn(retryAt ? "Worker job failed; will retry" : "Worker job failed", {
        ...fields,
        error: message,
        retryAt: retryAt?.toISOString() ?? null,
      });
      return outcome(retryAt ? "retrying" : "failed");
    }
  };

  /** Claims and runs at most one job. */
  const runOnce = async (): Promise<WorkerRunOutcome> => {
    const abandoned = await repository.failAbandoned(now());
    if (abandoned > 0) log.warn("Failed Worker jobs abandoned on their last attempt", { count: abandoned });
    const job = await repository.claimNext({ workerId, leaseMs, now: now() });
    return job ? runJob(job) : { status: "idle" };
  };

  const poll = async () => {
    while (!shutdown.signal.aborted) {
      try {
        const { status } = await runOnce();
        if (status === "idle") await sleep(pollIntervalMs, shutdown.signal);
      } catch (error) {
        // A database blip must not end the process; try again after a pause.
        log.error("Worker poll failed", { error: describeError(error) });
        await sleep(pollIntervalMs, shutdown.signal);
      }
    }
  };

  return {
    runOnce,
    /** Polls until stop(); resolves once the loop has ended. */
    start: () => (loop ??= poll()),
    /** Lets the current job settle, then ends the loop. */
    stop: async () => {
      shutdown.abort();
      await loop;
    },
    isRunning: () => loop !== null && !shutdown.signal.aborted,
  };
};

export type WorkerRunner = ReturnType<typeof createWorkerRunner>;
