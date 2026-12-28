import { parseArgs } from "node:util";
import mongoose from "mongoose";
import type { WorkerJob } from "@/contracts/worker-jobs";
import { createMongooseWorkerJobRepository } from "@/lib/worker-queue/mongoose-worker-job-repository";
import { enqueueWorkerJob } from "@/lib/worker-queue/worker-job-repository";

const USAGE = `Queues one Worker job and prints it.

  node dist/worker/enqueue.mjs --kind diagnostics.echo --payload '{"message":"hello"}' [--tenant tenant-default] [--wait 30000]

--wait polls until the job succeeds or fails, and exits 1 unless it succeeded.
Reads MONGODB_URI.`;

const FINAL = new Set(["succeeded", "failed"]);

const waitForFinish = async (tenantId: string, id: string, timeoutMs: number): Promise<WorkerJob | null> => {
  const repository = createMongooseWorkerJobRepository();
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const job = await repository.getById(tenantId, id);
    if (job && FINAL.has(job.state)) return job;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return repository.getById(tenantId, id);
};

const main = async () => {
  const { values } = parseArgs({
    options: {
      kind: { type: "string" },
      payload: { type: "string", default: "{}" },
      tenant: { type: "string", default: "tenant-default" },
      wait: { type: "string" },
      help: { type: "boolean", default: false },
    },
  });
  if (values.help || !values.kind) {
    console.log(USAGE);
    return values.help ? 0 : 2;
  }
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error("MONGODB_URI is required");

  await mongoose.connect(uri, { serverSelectionTimeoutMS: 10_000 });
  try {
    const { job, created } = await enqueueWorkerJob(createMongooseWorkerJobRepository(), {
      tenantId: values.tenant,
      kind: values.kind,
      payload: JSON.parse(values.payload),
    });
    console.log(JSON.stringify({ created, job }));
    if (!values.wait) return 0;
    const finished = await waitForFinish(job.tenantId, job.id, Number(values.wait));
    console.log(JSON.stringify({ job: finished }));
    return finished?.state === "succeeded" ? 0 : 1;
  } finally {
    await mongoose.disconnect();
  }
};

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  },
);
