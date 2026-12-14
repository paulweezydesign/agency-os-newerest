import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CHECK_TIMEOUT_MS,
  HealthCheckTimeoutError,
  OK_TTL_MS,
  UNAVAILABLE_TTL_MS,
  createHealthCheck,
  describeHealthFailure,
  reportHealthFailure,
} from "./health-check";

const clock = (start = 1_000_000) => {
  let time = start;
  return { now: () => time, advance: (ms: number) => { time += ms; } };
};

const deferred = () => {
  let resolve = () => {};
  let reject = (_error: unknown) => {};
  const promise = new Promise<void>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

describe("createHealthCheck", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("answers ok when the check resolves, and reports nothing", async () => {
    const report = vi.fn();
    const health = createHealthCheck({ check: async () => undefined, report });

    expect(await health.status()).toBe("ok");
    expect(report).not.toHaveBeenCalled();
  });

  it("answers unavailable when the check rejects, and reports that error once", async () => {
    const failure = new Error("mongodb://user:not-a-real-password@db.internal.example/app refused");
    const report = vi.fn();
    const health = createHealthCheck({ check: () => Promise.reject(failure), report });

    expect(await health.status()).toBe("unavailable");
    expect(report).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith(failure);
  });

  it("answers unavailable when the check throws before returning a promise", async () => {
    const report = vi.fn();
    const health = createHealthCheck({
      check: () => { throw new TypeError("not configured"); },
      report,
    });

    expect(await health.status()).toBe("unavailable");
    expect(report).toHaveBeenCalledTimes(1);
  });

  it("answers unavailable when the check has not answered within the timeout", async () => {
    const report = vi.fn();
    const hung = deferred();
    const health = createHealthCheck({ check: () => hung.promise, report });

    const pending = health.status();
    let settled = false;
    void pending.then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(CHECK_TIMEOUT_MS - 1);
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toBe("unavailable");
    expect(report).toHaveBeenCalledTimes(1);
    expect(report.mock.calls[0][0]).toBeInstanceOf(HealthCheckTimeoutError);

    // The abandoned check settling later changes nothing and is not reported again.
    hung.reject(new Error("late failure"));
    await vi.advanceTimersByTimeAsync(0);
    expect(report).toHaveBeenCalledTimes(1);
  });

  it("leaves no timer behind once the check has answered", async () => {
    const health = createHealthCheck({ check: async () => undefined, report: vi.fn() });

    await health.status();

    expect(vi.getTimerCount()).toBe(0);
  });

  it("remembers ok for 5 seconds, then checks again", async () => {
    const time = clock();
    const check = vi.fn(async () => undefined);
    const health = createHealthCheck({ check, now: time.now, report: vi.fn() });

    expect(OK_TTL_MS).toBe(5_000);
    await health.status();
    time.advance(OK_TTL_MS - 1);
    expect(await health.status()).toBe("ok");
    expect(check).toHaveBeenCalledTimes(1);

    time.advance(1);
    expect(await health.status()).toBe("ok");
    expect(check).toHaveBeenCalledTimes(2);
  });

  it("remembers unavailable for 2 seconds only, so recovery shows quickly", async () => {
    const time = clock();
    const report = vi.fn();
    const check = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("down"))
      .mockResolvedValue(undefined);
    const health = createHealthCheck({ check, now: time.now, report });

    expect(UNAVAILABLE_TTL_MS).toBe(2_000);
    expect(UNAVAILABLE_TTL_MS).toBeLessThan(OK_TTL_MS);
    expect(await health.status()).toBe("unavailable");
    time.advance(UNAVAILABLE_TTL_MS - 1);
    expect(await health.status()).toBe("unavailable");
    expect(check).toHaveBeenCalledTimes(1);
    // A remembered failure is not written to the log again.
    expect(report).toHaveBeenCalledTimes(1);

    time.advance(1);
    expect(await health.status()).toBe("ok");
    expect(check).toHaveBeenCalledTimes(2);
  });

  it("counts a remembered answer's age from when its check finished, so a slow check is not repeated at once", async () => {
    const hung = deferred();
    const check = vi.fn(() => hung.promise);
    const health = createHealthCheck({ check, report: vi.fn() });

    const first = health.status();
    await vi.advanceTimersByTimeAsync(CHECK_TIMEOUT_MS);
    expect(await first).toBe("unavailable");

    await vi.advanceTimersByTimeAsync(UNAVAILABLE_TTL_MS - 1);
    expect(await health.status()).toBe("unavailable");
    expect(check).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    void health.status();
    await vi.advanceTimersByTimeAsync(0);
    expect(check).toHaveBeenCalledTimes(2);
  });

  it("checks again when the clock was set back, instead of keeping an answer past its time", async () => {
    const time = clock();
    const check = vi
      .fn<() => Promise<void>>()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValue(new Error("down"));
    const health = createHealthCheck({ check, now: time.now, report: vi.fn() });

    expect(await health.status()).toBe("ok");
    // Set back by an hour, an "ok" compared against its expiry time alone would be kept for that hour.
    time.advance(-3_600_000);

    expect(await health.status()).toBe("unavailable");
    expect(check).toHaveBeenCalledTimes(2);
  });

  it("shares one check between requests that arrive while it runs", async () => {
    const first = deferred();
    const check = vi.fn(() => first.promise);
    const health = createHealthCheck({ check, report: vi.fn() });

    const answers = Promise.all([health.status(), health.status(), health.status()]);
    await vi.advanceTimersByTimeAsync(0);
    expect(check).toHaveBeenCalledTimes(1);

    first.resolve();
    expect(await answers).toEqual(["ok", "ok", "ok"]);
    expect(check).toHaveBeenCalledTimes(1);
  });

  it("shares one failing check between concurrent requests and reports it once", async () => {
    const first = deferred();
    const check = vi.fn(() => first.promise);
    const report = vi.fn();
    const health = createHealthCheck({ check, report });

    const answers = Promise.all([health.status(), health.status()]);
    first.reject(new Error("down"));

    expect(await answers).toEqual(["unavailable", "unavailable"]);
    expect(check).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledTimes(1);
  });

  it("starts a new check after the shared one finished and its answer expired", async () => {
    const time = clock();
    const check = vi.fn(async () => undefined);
    const health = createHealthCheck({ check, now: time.now, report: vi.fn() });

    await Promise.all([health.status(), health.status()]);
    time.advance(OK_TTL_MS);
    await Promise.all([health.status(), health.status()]);

    expect(check).toHaveBeenCalledTimes(2);
  });

  it("keeps the remembered answer when the report itself throws", async () => {
    const time = clock();
    const check = vi.fn(() => Promise.reject(new Error("down")));
    const health = createHealthCheck({
      check,
      now: time.now,
      report: () => { throw new Error("log write failed"); },
    });

    await expect(health.status()).rejects.toThrow("log write failed");
    await expect(health.status()).resolves.toBe("unavailable");
    expect(check).toHaveBeenCalledTimes(1);
  });
});

describe("reportHealthFailure", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("writes one line with the error class and none of its message", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    class MongoServerSelectionError extends Error {
      override name = "MongoServerSelectionError";
    }

    reportHealthFailure(
      new MongoServerSelectionError("connect ECONNREFUSED mongodb://user:not-a-real-password@db.internal.example:27017"),
    );

    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith("[health] database check failed: MongoServerSelectionError");
  });

  it("names the timeout", () => {
    expect(describeHealthFailure(new HealthCheckTimeoutError())).toBe("HealthCheckTimeoutError");
  });

  it.each([
    ["a thrown string", "mongodb://user:not-a-real-password@db.internal.example"],
    ["undefined", undefined],
    ["an error whose name is not a plain class name", Object.assign(new Error("x"), { name: "mongodb://db.internal.example failed" })],
    ["an error with an overlong name", Object.assign(new Error("x"), { name: "E".repeat(61) })],
    ["an error named after a host", Object.assign(new Error("x"), { name: "db.internal.example" })],
    ["an error named after an address", Object.assign(new Error("x"), { name: "10-0-0-12" })],
  ])("prints nothing taken from %s", (_label, thrown) => {
    expect(describeHealthFailure(thrown)).toBe("unknown error");
  });
});
