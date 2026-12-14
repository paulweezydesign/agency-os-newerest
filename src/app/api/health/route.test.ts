import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ pingDatabase: vi.fn<() => Promise<void>>() }));

// The database check is injected; these tests open no connection.
vi.mock("@/lib/health/database-check", () => ({ pingDatabase: mocks.pingDatabase }));
// Importing sign-in from the health route would fail every test in this file.
vi.mock("@/auth", () => {
  throw new Error("The health route must not load sign-in");
});

// A fresh module graph per test: the route remembers its last answer in-process.
const loadRoute = async () => {
  vi.resetModules();
  return import("./route");
};

const SECRET_LOOKING = "mongodb://user:not-a-real-password@db.internal.example:27017/app";

describe("GET /api/health", () => {
  let log: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    mocks.pingDatabase.mockReset();
    log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("answers 200 and exactly {\"status\":\"ok\"} when the database answers", async () => {
    mocks.pingDatabase.mockResolvedValue(undefined);
    const { GET } = await loadRoute();

    const response = await GET();

    expect(response.status).toBe(200);
    expect(await response.text()).toBe('{"status":"ok"}');
    expect(log).not.toHaveBeenCalled();
  });

  it("answers 503 and exactly {\"status\":\"unavailable\"} when it does not", async () => {
    mocks.pingDatabase.mockRejectedValue(new Error(`connect ECONNREFUSED ${SECRET_LOOKING}`));
    const { GET } = await loadRoute();

    const response = await GET();

    expect(response.status).toBe(503);
    expect(await response.text()).toBe('{"status":"unavailable"}');
  });

  it("answers 503 when the database has not answered within 2 seconds", async () => {
    vi.useFakeTimers();
    mocks.pingDatabase.mockReturnValue(new Promise<void>(() => undefined));
    const { GET } = await loadRoute();

    const pending = GET();
    await vi.advanceTimersByTimeAsync(2_000);
    const response = await pending;

    expect(response.status).toBe(503);
    expect(await response.text()).toBe('{"status":"unavailable"}');
    expect(log).toHaveBeenCalledWith("[health] database check failed: HealthCheckTimeoutError");
  });

  it("writes one log line with the error class only, and puts no error text in the response", async () => {
    class MongoServerSelectionError extends Error {
      override name = "MongoServerSelectionError";
    }
    mocks.pingDatabase.mockRejectedValue(new MongoServerSelectionError(`cannot reach ${SECRET_LOOKING}`));
    const { GET } = await loadRoute();

    const response = await GET();
    const text = await response.text();

    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith("[health] database check failed: MongoServerSelectionError");
    const everythingSent = text + JSON.stringify([...response.headers]);
    for (const leak of ["mongodb://", "not-a-real-password", "db.internal.example", "MongoServerSelectionError", "cannot reach"]) {
      expect(everythingSent).not.toContain(leak);
    }
  });

  it("logs nothing taken from a thrown value that is not an error", async () => {
    mocks.pingDatabase.mockRejectedValue(SECRET_LOOKING);
    const { GET } = await loadRoute();

    const response = await GET();

    expect(response.status).toBe(503);
    expect(await response.text()).toBe('{"status":"unavailable"}');
    expect(log.mock.calls).toEqual([["[health] database check failed: unknown error"]]);
  });

  it("asks a failing database once for a burst of requests, and logs one line", async () => {
    mocks.pingDatabase.mockRejectedValue(new Error("down"));
    const { GET } = await loadRoute();

    const responses = await Promise.all(Array.from({ length: 100 }, () => GET()));

    expect(new Set(responses.map((response) => response.status))).toEqual(new Set([503]));
    expect(mocks.pingDatabase).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["ok", () => mocks.pingDatabase.mockResolvedValue(undefined)],
    ["unavailable", () => mocks.pingDatabase.mockRejectedValue(new Error("down"))],
  ])("sends only the status, as JSON that is never stored (%s)", async (status, arrange) => {
    arrange();
    const { GET } = await loadRoute();

    const response = await GET();

    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-type")).toBe("application/json");
    expect([...response.headers.keys()].sort()).toEqual(["cache-control", "content-type"]);
    expect(await response.json()).toEqual({ status });
  });

  it("asks the database once for requests that arrive together, and remembers the answer", async () => {
    mocks.pingDatabase.mockResolvedValue(undefined);
    const { GET } = await loadRoute();

    const responses = await Promise.all([GET(), GET(), GET()]);
    await GET();

    expect(responses.map((response) => response.status)).toEqual([200, 200, 200]);
    expect(mocks.pingDatabase).toHaveBeenCalledTimes(1);
  });

  it("asks again once a remembered failure is 2 seconds old", async () => {
    vi.useFakeTimers();
    mocks.pingDatabase.mockRejectedValueOnce(new Error("down")).mockResolvedValue(undefined);
    const { GET } = await loadRoute();

    expect((await GET()).status).toBe(503);
    await vi.advanceTimersByTimeAsync(1_999);
    expect((await GET()).status).toBe(503);
    await vi.advanceTimersByTimeAsync(1);
    expect((await GET()).status).toBe(200);
    expect(mocks.pingDatabase).toHaveBeenCalledTimes(2);
  });

  it("is never prerendered or cached, and handles GET only", async () => {
    const route = await loadRoute();

    expect(route.dynamic).toBe("force-dynamic");
    // Next.js answers 405 for a method the route file does not export, serves
    // HEAD from GET and answers OPTIONS itself.
    expect(Object.keys(route).sort()).toEqual(["GET", "dynamic"]);
  });

  it("needs no session: it answers without a request, a cookie or the sign-in module", async () => {
    mocks.pingDatabase.mockResolvedValue(undefined);
    const { GET } = await loadRoute();

    expect(GET.length).toBe(0);
    expect((await GET()).status).toBe(200);
  });
});
