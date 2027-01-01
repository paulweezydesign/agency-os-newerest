// Runs the built worker as its own process against a real MongoDB and
// proves it end to end: it answers its health check, finishes a queued
// diagnostics.echo job, and exits cleanly on SIGTERM.
//
//   npm run worker:build && MONGODB_URI=... node scripts/worker/smoke.mjs
//
// MONGODB_URI must name a local database (127.0.0.1 or localhost); the
// smoke test queues one job under its own tenant and removes it afterwards.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const uri = process.env.MONGODB_URI;
const port = Number(process.env.AGENCYOS_WORKER_HEALTH_PORT ?? 8787);
const tenant = `worker-smoke-${randomUUID()}`;

const fail = (message) => {
  console.error(`Worker smoke test failed: ${message}`);
  process.exit(1);
};

if (!uri || !/^mongodb:\/\/(127\.0\.0\.1|localhost)[:/]/.test(uri)) {
  fail("set MONGODB_URI to a local MongoDB, such as mongodb://127.0.0.1:27017/agencyos_smoke?directConnection=true");
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const run = (args, env) =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, args, { cwd: root, env: { ...process.env, ...env } });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("exit", (code) => resolve({ code, output }));
  });

const worker = spawn(process.execPath, ["--enable-source-maps", "dist/worker/main.mjs"], {
  cwd: root,
  env: {
    ...process.env,
    AGENCYOS_WORKER_ID: "worker-smoke",
    AGENCYOS_WORKER_POLL_MS: "200",
    AGENCYOS_WORKER_HEALTH_PORT: String(port),
  },
  stdio: ["ignore", "inherit", "inherit"],
});
const exited = new Promise((resolve) => worker.on("exit", (code, signal) => resolve({ code, signal })));

try {
  const healthy = await (async () => {
    for (let i = 0; i < 60; i++) {
      const response = await fetch(`http://127.0.0.1:${port}/healthz`).catch(() => null);
      if (response?.status === 200) return response.json();
      await sleep(500);
    }
    return null;
  })();
  if (!healthy) fail("the worker did not answer GET /healthz with 200 within 30 seconds");
  console.log(`Health check: ${JSON.stringify(healthy)}`);

  const message = `smoke ${randomUUID()}`;
  const enqueue = await run(
    ["dist/worker/enqueue.mjs", "--tenant", tenant, "--kind", "diagnostics.echo", "--payload", JSON.stringify({ message }), "--wait", "20000"],
    {},
  );
  const lines = enqueue.output.trim().split("\n");
  const finished = JSON.parse(lines.at(-1)).job;
  if (enqueue.code !== 0 || finished?.state !== "succeeded") fail(`the job did not succeed:\n${enqueue.output}`);
  if (finished.result?.message !== message || finished.result?.workerId !== "worker-smoke") {
    fail(`unexpected result ${JSON.stringify(finished.result)}`);
  }
  console.log(`Job ${finished.id} succeeded on attempt ${finished.attempts}: ${JSON.stringify(finished.result)}`);

  worker.kill("SIGTERM");
  const exit = await Promise.race([exited, sleep(15_000).then(() => null)]);
  if (!exit) fail("the worker did not stop within 15 seconds of SIGTERM");
  if (exit.code !== 0) fail(`the worker exited with ${JSON.stringify(exit)} after SIGTERM`);
  console.log("Worker stopped cleanly on SIGTERM.");
} finally {
  if (worker.exitCode === null) worker.kill("SIGKILL");
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 5_000 });
  await mongoose.connection.collection("workerjobs").deleteMany({ tenantId: tenant });
  await mongoose.disconnect();
}
