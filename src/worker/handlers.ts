import type { WorkerHandlers } from "./runner";

/** The worker's handler for each kind in src/contracts/worker-jobs.ts. */
export const workerHandlers: WorkerHandlers = {
  "diagnostics.echo": async ({ message }, { workerId }) => ({ message, workerId }),
};
