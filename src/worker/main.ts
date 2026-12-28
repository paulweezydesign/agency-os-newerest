import mongoose from "mongoose";
import { createMongooseWorkerJobRepository } from "@/lib/worker-queue/mongoose-worker-job-repository";
import { readWorkerConfig } from "./config";
import { workerHandlers } from "./handlers";
import { startHealthServer } from "./health-server";
import { createJsonLog } from "./log";
import { createWorkerRunner } from "./runner";

/**
 * The worker process. It deploys on its own (worker.Dockerfile) and shares
 * only MongoDB and src/contracts with the Next.js control plane.
 */
const main = async () => {
  const config = readWorkerConfig();
  const log = createJsonLog({ service: "agencyos-worker", workerId: config.workerId });

  await mongoose.connect(config.mongoUri, { serverSelectionTimeoutMS: 10_000 });
  log.info("Connected to MongoDB");

  const runner = createWorkerRunner({
    repository: createMongooseWorkerJobRepository(),
    handlers: workerHandlers,
    workerId: config.workerId,
    leaseMs: config.leaseMs,
    pollIntervalMs: config.pollIntervalMs,
    log,
  });

  const health = config.healthPort
    ? await startHealthServer({
        port: config.healthPort,
        workerId: config.workerId,
        isHealthy: () => runner.isRunning() && mongoose.connection.readyState === 1,
      })
    : null;

  let stopping = false;
  const stop = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    log.info("Stopping after the current job", { signal });
    await runner.stop();
    await health?.close();
    await mongoose.disconnect();
    log.info("Stopped");
  };
  process.once("SIGTERM", () => void stop("SIGTERM"));
  process.once("SIGINT", () => void stop("SIGINT"));

  log.info("Polling for Worker jobs", {
    pollIntervalMs: config.pollIntervalMs,
    leaseMs: config.leaseMs,
    healthPort: health?.port ?? null,
  });
  await runner.start();
};

main().catch((error: unknown) => {
  console.error(
    JSON.stringify({
      time: new Date().toISOString(),
      level: "error",
      service: "agencyos-worker",
      message: "Worker could not start",
      error: error instanceof Error ? error.message : String(error),
    }),
  );
  process.exit(1);
});
