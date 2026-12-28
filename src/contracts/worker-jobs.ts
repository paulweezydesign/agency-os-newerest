import { z } from "zod";

/**
 * The contract between the control plane (the Next.js app) and the worker
 * (src/worker). The control plane queues a Worker job; the worker claims it,
 * checks its payload against the schema here, runs the handler for its kind
 * and checks the handler's result against the schema here too. Both sides
 * take job kinds, payloads and results only from this file, so the web app,
 * the worker and any integration that queues work cannot drift apart.
 *
 * Adding a kind: add its payload and result schemas below, add it to
 * workerJobRequestSchema, and add its handler in src/worker/handlers.ts.
 * TypeScript refuses the worker until every kind has a handler.
 */

export const workerJobPayloadSchemas = {
  /** Echoes a message. Proves a deployed worker reaches the queue and can finish a job. */
  "diagnostics.echo": z.object({ message: z.string().trim().min(1).max(500) }),
} as const;

export const workerJobResultSchemas = {
  "diagnostics.echo": z.object({ message: z.string(), workerId: z.string() }),
} as const satisfies Record<keyof typeof workerJobPayloadSchemas, z.ZodType>;

export type WorkerJobKind = keyof typeof workerJobPayloadSchemas;
export type WorkerJobPayload<K extends WorkerJobKind> = z.infer<(typeof workerJobPayloadSchemas)[K]>;
export type WorkerJobResult<K extends WorkerJobKind> = z.infer<(typeof workerJobResultSchemas)[K]>;

export const WORKER_JOB_KINDS = Object.keys(workerJobPayloadSchemas) as [WorkerJobKind, ...WorkerJobKind[]];
export const workerJobKindSchema = z.enum(WORKER_JOB_KINDS);

const requestFor = <K extends WorkerJobKind>(kind: K) =>
  z.object({ kind: z.literal(kind), payload: workerJobPayloadSchemas[kind] });

/** A kind with a payload that matches it. */
export const workerJobRequestSchema = z.discriminatedUnion("kind", [requestFor("diagnostics.echo")]);
export type WorkerJobRequest = z.infer<typeof workerJobRequestSchema>;

/**
 * queued: waiting for runAfter. running: claimed by one worker until its
 * lease expires. succeeded and failed are final.
 */
export const workerJobStateSchema = z.enum(["queued", "running", "succeeded", "failed"]);
export type WorkerJobState = z.infer<typeof workerJobStateSchema>;

export const WORKER_JOB_DEFAULT_MAX_ATTEMPTS = 3;
export const WORKER_JOB_MAX_ATTEMPTS_LIMIT = 10;

export const enqueueWorkerJobInputSchema = z
  .object({
    tenantId: z.string().trim().min(1),
    /** One Worker job per tenant and key, so a retried request queues the work once. */
    dedupeKey: z.string().trim().min(8).max(200).optional(),
    maxAttempts: z.number().int().min(1).max(WORKER_JOB_MAX_ATTEMPTS_LIMIT).default(WORKER_JOB_DEFAULT_MAX_ATTEMPTS),
    /** The earliest time a worker may start the job. Defaults to now. */
    runAfter: z.iso.datetime().optional(),
  })
  .and(workerJobRequestSchema);
export type EnqueueWorkerJobInput = z.infer<typeof enqueueWorkerJobInputSchema>;

export const workerJobSchema = z.object({
  id: z.string(),
  tenantId: z.string(),
  kind: workerJobKindSchema,
  /** Checked against the kind's payload schema when a worker runs it, not when it is read. */
  payload: z.unknown(),
  state: workerJobStateSchema,
  dedupeKey: z.string().nullable(),
  attempts: z.number().int().min(0),
  maxAttempts: z.number().int().min(1),
  runAfter: z.iso.datetime(),
  lockedBy: z.string().nullable(),
  leaseExpiresAt: z.iso.datetime().nullable(),
  result: z.unknown().nullable(),
  error: z.string().nullable(),
  finishedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type WorkerJob = z.infer<typeof workerJobSchema>;
