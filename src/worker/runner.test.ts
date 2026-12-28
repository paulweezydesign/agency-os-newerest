import { afterEach, describe, expect, it, vi } from "vitest";
import { createInMemoryWorkerJobRepository, enqueueWorkerJob } from "@/lib/worker-queue/worker-job-repository";
import { workerHandlers } from "./handlers";
import { silentLog } from "./log";
import { createWorkerRunner, defaultRetryDelayMs, type WorkerHandlers } from "./runner";

const TENANT = "tenant-a";

const setup = (handlers: WorkerHandlers = workerHandlers, start = "2026-12-01T00:00:00.000Z") => {
  let current = new Date(start);
  const now = () => new Date(current);
  const advance = (ms: number) => (current = new Date(current.getTime() + ms));
  const repository = createInMemoryWorkerJobRepository(now);
  const runner = (workerId = "worker-1", leaseMs = 60_000) =>
    createWorkerRunner({ repository, handlers, workerId, leaseMs, pollIntervalMs: 10, log: silentLog, now });
  const enqueue = (message = "hello", extra: Record<string, unknown> = {}) =>
    enqueueWorkerJob(repository, { tenantId: TENANT, kind: "diagnostics.echo", payload: { message }, ...extra });
  return { repository, runner, enqueue, advance };
};

const failingThen = (failures: number): WorkerHandlers => {
  let calls = 0;
  return {
    "diagnostics.echo": async ({ message }, { workerId }) => {
      calls += 1;
      if (calls <= failures) throw new Error(`boom ${calls}`);
      return { message, workerId };
    },
  };
};

afterEach(() => {
  vi.useRealTimers();
});

describe("createWorkerRunner", () => {
  it("is idle when nothing is due", async () => {
    const { runner } = setup();
    expect(await runner().runOnce()).toEqual({ status: "idle" });
  });

  it("runs a queued job and stores the handler's result", async () => {
    const { runner, enqueue, repository } = setup();
    const { job } = await enqueue("ping");

    expect(await runner().runOnce()).toEqual({ status: "succeeded", jobId: job.id, kind: "diagnostics.echo" });
    expect(await repository.getById(TENANT, job.id)).toMatchObject({
      state: "succeeded",
      attempts: 1,
      result: { message: "ping", workerId: "worker-1" },
      lockedBy: null,
      leaseExpiresAt: null,
      finishedAt: "2026-12-01T00:00:00.000Z",
    });
  });

  it("waits for runAfter", async () => {
    const { runner, enqueue, advance } = setup();
    await enqueue("later", { runAfter: "2026-12-01T00:05:00.000Z" });

    expect(await runner().runOnce()).toEqual({ status: "idle" });
    advance(5 * 60_000);
    expect((await runner().runOnce()).status).toBe("succeeded");
  });

  it("retries a failed attempt after the backoff, then succeeds", async () => {
    const { runner, enqueue, repository, advance } = setup(failingThen(1));
    const { job } = await enqueue();

    expect((await runner().runOnce()).status).toBe("retrying");
    expect(await repository.getById(TENANT, job.id)).toMatchObject({
      state: "queued",
      attempts: 1,
      error: "boom 1",
      runAfter: "2026-12-01T00:00:05.000Z",
    });

    expect((await runner().runOnce()).status).toBe("idle");
    advance(defaultRetryDelayMs(1));
    expect((await runner().runOnce()).status).toBe("succeeded");
    expect(await repository.getById(TENANT, job.id)).toMatchObject({ state: "succeeded", attempts: 2, error: null });
  });

  it("fails the job for good once its attempts are used up", async () => {
    const { runner, enqueue, repository, advance } = setup(failingThen(5));
    const { job } = await enqueue("x", { maxAttempts: 2 });

    expect((await runner().runOnce()).status).toBe("retrying");
    advance(defaultRetryDelayMs(1));
    expect((await runner().runOnce()).status).toBe("failed");
    expect(await repository.getById(TENANT, job.id)).toMatchObject({ state: "failed", attempts: 2, error: "boom 2" });
    advance(3_600_000);
    expect((await runner().runOnce()).status).toBe("idle");
  });

  it("fails a stored payload that no longer matches the contract without retrying", async () => {
    const handler = vi.fn(workerHandlers["diagnostics.echo"]);
    const { runner, repository } = setup({ "diagnostics.echo": handler });
    const { job } = await repository.enqueue({
      tenantId: TENANT,
      kind: "diagnostics.echo",
      payload: { text: "wrong field" } as never,
      maxAttempts: 3,
    });

    expect((await runner().runOnce()).status).toBe("failed");
    expect(handler).not.toHaveBeenCalled();
    const stored = await repository.getById(TENANT, job.id);
    expect(stored?.state).toBe("failed");
    expect(stored?.error).toMatch(/payload does not match the diagnostics\.echo contract/);
  });

  it("treats a result that breaks the contract as a failed attempt", async () => {
    const { runner, enqueue, repository } = setup({
      "diagnostics.echo": async () => ({ message: 42 }) as never,
    });
    const { job } = await enqueue();

    expect((await runner().runOnce()).status).toBe("retrying");
    expect((await repository.getById(TENANT, job.id))?.error).toMatch(/result does not match the contract/);
  });

  it("reclaims a job whose worker died, and fails it once the last attempt is abandoned", async () => {
    const { runner, enqueue, repository, advance } = setup();
    const { job } = await enqueue("x", { maxAttempts: 2 });

    // A worker claims the job and dies without finishing it.
    await repository.claimNext({ workerId: "dead-worker", leaseMs: 60_000, now: new Date("2026-12-01T00:00:00.000Z") });
    expect((await runner().runOnce()).status).toBe("idle");

    advance(60_000);
    await repository.claimNext({ workerId: "dead-again", leaseMs: 60_000, now: new Date("2026-12-01T00:01:00.000Z") });
    advance(60_000);

    expect((await runner().runOnce()).status).toBe("idle");
    expect(await repository.getById(TENANT, job.id)).toMatchObject({
      state: "failed",
      attempts: 2,
      error: "The worker stopped before it finished the last attempt.",
    });
  });

  it("discards a result when another worker took over the lease", async () => {
    const { repository, enqueue, advance } = setup();
    let release: () => void = () => {};
    const slow: WorkerHandlers = {
      "diagnostics.echo": ({ message }, { workerId }) =>
        new Promise((resolve) => (release = () => resolve({ message, workerId }))),
    };
    const now = () => new Date("2026-12-01T00:00:00.000Z");
    const first = createWorkerRunner({
      repository,
      handlers: slow,
      workerId: "worker-1",
      leaseMs: 60_000,
      pollIntervalMs: 10,
      log: silentLog,
      now,
    });
    const { job } = await enqueue();

    const running = first.runOnce();
    await vi.waitFor(async () => expect((await repository.getById(TENANT, job.id))?.lockedBy).toBe("worker-1"));
    // The lease runs out and another worker claims the job.
    advance(60_000);
    await repository.claimNext({ workerId: "worker-2", leaseMs: 60_000, now: new Date("2026-12-01T00:01:00.000Z") });
    release();

    expect((await running).status).toBe("lease_lost");
    expect(await repository.getById(TENANT, job.id)).toMatchObject({ state: "running", lockedBy: "worker-2" });
  });

  it("renews the lease while a handler is still working", async () => {
    vi.useFakeTimers();
    const { repository, enqueue } = setup();
    const extend = vi.spyOn(repository, "extendLease");
    let release: () => void = () => {};
    const runner = createWorkerRunner({
      repository,
      handlers: {
        "diagnostics.echo": ({ message }, { workerId }) =>
          new Promise((resolve) => (release = () => resolve({ message, workerId }))),
      },
      workerId: "worker-1",
      leaseMs: 30_000,
      pollIntervalMs: 10,
      log: silentLog,
    });
    await enqueue();

    const running = runner.runOnce();
    await vi.advanceTimersByTimeAsync(25_000);
    expect(extend).toHaveBeenCalledTimes(2);
    release();
    expect((await running).status).toBe("succeeded");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(extend).toHaveBeenCalledTimes(2);
  });

  it("polls until stopped, finishing the job in hand", async () => {
    const { runner, enqueue, repository } = setup();
    const worker = runner();
    const loop = worker.start();
    expect(worker.isRunning()).toBe(true);

    const { job } = await enqueue("while polling");
    await vi.waitFor(async () => expect((await repository.getById(TENANT, job.id))?.state).toBe("succeeded"));

    await worker.stop();
    await loop;
    expect(worker.isRunning()).toBe(false);
  });

  it("keeps polling after the database fails a claim", async () => {
    const { repository, enqueue } = setup();
    const claim = repository.claimNext;
    let failures = 1;
    repository.claimNext = async (options) => {
      if (failures-- > 0) throw new Error("connection reset");
      return claim(options);
    };
    const error = vi.fn();
    const worker = createWorkerRunner({
      repository,
      handlers: workerHandlers,
      workerId: "worker-1",
      leaseMs: 60_000,
      pollIntervalMs: 10,
      log: { ...silentLog, error },
    });
    const { job } = await enqueue();

    worker.start();
    await vi.waitFor(async () => expect((await repository.getById(TENANT, job.id))?.state).toBe("succeeded"));
    await worker.stop();
    expect(error).toHaveBeenCalledWith("Worker poll failed", { error: "connection reset" });
  });
});

describe("enqueueWorkerJob", () => {
  it("queues a job once per dedupe key", async () => {
    const { enqueue, repository } = setup();
    const first = await enqueue("a", { dedupeKey: "request-123456" });
    const second = await enqueue("b", { dedupeKey: "request-123456" });

    expect(first.created).toBe(true);
    expect(second).toEqual({ job: first.job, created: false });
    expect(repository.all()).toHaveLength(1);
  });

  it("refuses input that breaks the contract before storing anything", async () => {
    const { repository } = setup();
    await expect(
      enqueueWorkerJob(repository, { tenantId: TENANT, kind: "diagnostics.echo", payload: {} }),
    ).rejects.toThrow();
    expect(repository.all()).toHaveLength(0);
  });
});
