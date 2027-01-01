import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMongooseWorkerJobRepository } from "./mongoose-worker-job-repository";
import { getWorkerJobModel } from "./worker-job-model";
import { enqueueWorkerJob } from "./worker-job-repository";

const mongoUri = process.env.MONGODB_TEST_URI;
// Explicit opt-in; never connect to a production or remote database from this suite.
const mongoEnabled =
  !!mongoUri && /^mongodb:\/\/(127\.0\.0\.1|localhost):\d+\/[^?]*test[^?]*(\?|$)/.test(mongoUri);
const tenantId = `worker-queue-test-${randomUUID()}`;
const at = (iso: string) => new Date(iso);

describe.skipIf(!mongoEnabled)("createMongooseWorkerJobRepository with MongoDB (opt-in)", () => {
  const repository = createMongooseWorkerJobRepository();
  const enqueue = (message: string, extra: Record<string, unknown> = {}) =>
    enqueueWorkerJob(repository, { tenantId, kind: "diagnostics.echo", payload: { message }, ...extra });
  const clear = () => getWorkerJobModel().deleteMany({ tenantId });

  beforeAll(async () => {
    await mongoose.connect(mongoUri!, { serverSelectionTimeoutMS: 5_000 });
  });
  afterAll(async () => {
    await clear();
    await mongoose.disconnect();
  });

  it("queues once per dedupe key", async () => {
    await clear();
    const first = await enqueue("a", { dedupeKey: `key-${randomUUID()}` });
    const second = await enqueue("b", { dedupeKey: first.job.dedupeKey });
    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.job.id).toBe(first.job.id);
    expect(second.job.payload).toEqual({ message: "a" });
  });

  it("never hands one job to two workers claiming at once", async () => {
    await clear();
    await Promise.all(["1", "2", "3"].map((message) => enqueue(message, { runAfter: "2026-01-01T00:00:00.000Z" })));
    const now = at("2026-01-01T00:00:01.000Z");

    const claims = await Promise.all(
      Array.from({ length: 6 }, (_, index) => repository.claimNext({ workerId: `w${index}`, leaseMs: 60_000, now })),
    );
    const claimed = claims.filter((job) => job !== null);
    expect(claimed).toHaveLength(3);
    expect(new Set(claimed.map((job) => job.id)).size).toBe(3);
    claimed.forEach((job) => {
      expect(job.state).toBe("running");
      expect(job.attempts).toBe(1);
      expect(job.leaseExpiresAt).toBe("2026-01-01T00:01:01.000Z");
    });
  });

  it("claims the oldest due job and leaves future ones queued", async () => {
    await clear();
    await enqueue("future", { runAfter: "2026-06-01T00:00:00.000Z" });
    const { job: due } = await enqueue("due", { runAfter: "2026-01-01T00:00:00.000Z" });
    const now = at("2026-02-01T00:00:00.000Z");

    expect((await repository.claimNext({ workerId: "w", leaseMs: 1_000, now }))?.id).toBe(due.id);
    expect(await repository.claimNext({ workerId: "w", leaseMs: 1_000, now })).toBeNull();
  });

  it("only lets the lease holder finish, retry or extend a job", async () => {
    await clear();
    const { job } = await enqueue("x", { runAfter: "2026-01-01T00:00:00.000Z" });
    const now = at("2026-01-01T00:00:00.000Z");
    await repository.claimNext({ workerId: "holder", leaseMs: 60_000, now });

    expect(await repository.complete(job.id, "intruder", { message: "x", workerId: "intruder" }, now)).toBeNull();
    expect(await repository.extendLease(job.id, "intruder", 60_000, now)).toBeNull();
    expect((await repository.extendLease(job.id, "holder", 120_000, now))?.leaseExpiresAt).toBe(
      "2026-01-01T00:02:00.000Z",
    );

    const retry = await repository.fail(job.id, "holder", {
      error: "boom",
      retryAt: at("2026-01-01T00:05:00.000Z"),
      now,
    });
    expect(retry).toMatchObject({ state: "queued", error: "boom", lockedBy: null, runAfter: "2026-01-01T00:05:00.000Z" });

    await repository.claimNext({ workerId: "holder", leaseMs: 60_000, now: at("2026-01-01T00:05:00.000Z") });
    const done = await repository.complete(job.id, "holder", { message: "x", workerId: "holder" }, now);
    expect(done).toMatchObject({
      state: "succeeded",
      attempts: 2,
      error: null,
      result: { message: "x", workerId: "holder" },
      finishedAt: "2026-01-01T00:00:00.000Z",
    });
  });

  it("reclaims an expired lease with attempts left and fails one without", async () => {
    await clear();
    const { job: retryable } = await enqueue("r", { runAfter: "2026-01-01T00:00:00.000Z", maxAttempts: 2 });
    const { job: spent } = await enqueue("s", { runAfter: "2026-01-01T00:00:01.000Z", maxAttempts: 1 });
    const start = at("2026-01-01T00:00:01.000Z");
    await repository.claimNext({ workerId: "dead", leaseMs: 1_000, now: start });
    await repository.claimNext({ workerId: "dead", leaseMs: 1_000, now: start });

    const later = at("2026-01-01T00:00:10.000Z");
    expect(await repository.failAbandoned(later)).toBe(1);
    expect(await repository.getById(tenantId, spent.id)).toMatchObject({
      state: "failed",
      error: "The worker stopped before it finished the last attempt.",
    });
    const reclaimed = await repository.claimNext({ workerId: "alive", leaseMs: 1_000, now: later });
    expect(reclaimed).toMatchObject({ id: retryable.id, lockedBy: "alive", attempts: 2 });
  });

  it("returns null for an id from another tenant or one that is not an ObjectId", async () => {
    const { job } = await enqueue("t");
    expect(await repository.getById("another-tenant", job.id)).toBeNull();
    expect(await repository.getById(tenantId, "not-an-id")).toBeNull();
  });
});
