import { hostname } from "node:os";
import { z } from "zod";

const workerEnvSchema = z.object({
  MONGODB_URI: z.string({ error: "MONGODB_URI is required" }).trim().min(1, "MONGODB_URI is required"),
  AGENCYOS_WORKER_ID: z.string().trim().min(1).max(200).optional(),
  AGENCYOS_WORKER_POLL_MS: z.coerce.number().int().min(100).max(60_000).default(1_000),
  AGENCYOS_WORKER_LEASE_MS: z.coerce.number().int().min(5_000).max(3_600_000).default(300_000),
  AGENCYOS_WORKER_HEALTH_PORT: z.coerce.number().int().min(1).max(65_535).optional(),
});

export type WorkerConfig = {
  mongoUri: string;
  workerId: string;
  pollIntervalMs: number;
  leaseMs: number;
  healthPort: number | null;
};

/** Reads the worker's settings. It needs no Auth.js or integration secrets. */
export const readWorkerConfig = (env: Record<string, string | undefined> = process.env): WorkerConfig => {
  // Hosts often set an unused variable to ""; treat that as unset.
  const present = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== undefined && value !== ""));
  const parsed = workerEnvSchema.safeParse(present);
  if (!parsed.success) {
    throw new Error(`The worker's environment is not valid:\n${z.prettifyError(parsed.error)}`);
  }
  const config = parsed.data;
  return {
    mongoUri: config.MONGODB_URI,
    workerId: config.AGENCYOS_WORKER_ID ?? `${hostname()}-${process.pid}`,
    pollIntervalMs: config.AGENCYOS_WORKER_POLL_MS,
    leaseMs: config.AGENCYOS_WORKER_LEASE_MS,
    healthPort: config.AGENCYOS_WORKER_HEALTH_PORT ?? null,
  };
};
