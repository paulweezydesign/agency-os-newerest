import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

// No mocks here: the real route handler, the real connection helper and the real driver.
const loadRoute = async () => {
  vi.resetModules();
  return import("./route");
};

const originalUri = process.env.MONGODB_URI;
const restoreUri = () => {
  if (originalUri === undefined) delete process.env.MONGODB_URI;
  else process.env.MONGODB_URI = originalUri;
};

describe("GET /api/health without a database", () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    await mongoose.disconnect();
    restoreUri();
  });

  it("loads and answers 503 when MONGODB_URI is not set at all", async () => {
    delete process.env.MONGODB_URI;
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { GET } = await loadRoute();

    const response = await GET();

    expect(response.status).toBe(503);
    expect(await response.text()).toBe('{"status":"unavailable"}');
    expect(log.mock.calls).toEqual([["[health] database check failed: Error"]]);
  });

  it("answers 503 after 2 seconds while the driver is still trying, and ignores the driver's late failure", async () => {
    // The driver's own default is to keep trying for 30 seconds. Here it gives up
    // 0.6 seconds after the health check did, so the test can watch the late failure.
    process.env.MONGODB_URI =
      "mongodb://127.0.0.1:1/agencyos_health_test?directConnection=true&serverSelectionTimeoutMS=2600";
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    const { GET } = await loadRoute();

    try {
      const started = Date.now();
      const response = await GET();
      const waited = Date.now() - started;

      expect(response.status).toBe(503);
      expect(waited).toBeGreaterThanOrEqual(1_900);
      expect(waited).toBeLessThan(2_500);
      expect(log.mock.calls).toEqual([["[health] database check failed: HealthCheckTimeoutError"]]);

      await vi.waitFor(() => expect(mongoose.connection.readyState).toBe(0), { timeout: 3_000 });
      await new Promise((resolve) => setImmediate(resolve));
      expect(log).toHaveBeenCalledTimes(1);
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });

  it("answers 503 and logs the driver's error class, not its message", async () => {
    // Loopback port 1 refuses connections; the short selection timeout keeps the driver from retrying for 30 seconds.
    process.env.MONGODB_URI =
      "mongodb://127.0.0.1:1/agencyos_health_test?directConnection=true&serverSelectionTimeoutMS=300";
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { GET } = await loadRoute();

    const response = await GET();

    expect(response.status).toBe(503);
    expect(await response.text()).toBe('{"status":"unavailable"}');
    expect(log).toHaveBeenCalledTimes(1);
    const line = String(log.mock.calls[0][0]);
    expect(line).toMatch(/^\[health\] database check failed: [A-Za-z]+$/);
    expect(line).not.toContain("127.0.0.1");
  });
});

const uri = process.env.MONGODB_TEST_URI;
// Explicit opt-in; never connect to a production or remote database from this suite.
const enabled =
  !!uri &&
  /^mongodb:\/\/(127\.0\.0\.1|localhost):\d+\/[^?]*test[^?]*(\?|$)/.test(uri);
// A database of this run's own. The check must leave it empty, so MongoDB never creates it.
const database = `agencyos_health_test_${randomUUID().replace(/-/g, "")}`;

describe.skipIf(!enabled)("GET /api/health against MongoDB (opt-in)", () => {
  beforeAll(() => {
    const target = new URL(uri!);
    target.pathname = `/${database}`;
    process.env.MONGODB_URI = target.href;
  });
  afterAll(async () => {
    await mongoose.connection.db?.dropDatabase().catch(() => undefined);
    await mongoose.disconnect();
    restoreUri();
  });

  it("answers 200 ok through the app's own connection, and writes nothing", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { GET } = await loadRoute();

    const response = await GET();

    expect(response.status).toBe(200);
    expect(await response.text()).toBe('{"status":"ok"}');
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(log).not.toHaveBeenCalled();

    expect(mongoose.connection.readyState).toBe(1);
    expect(mongoose.connection.name).toBe(database);
    expect(mongoose.modelNames()).toEqual([]);
    const { databases } = await mongoose.connection.getClient().db("admin").admin().listDatabases({ nameOnly: true });
    expect(databases.map((entry) => entry.name)).not.toContain(database);
    expect(await mongoose.connection.db!.listCollections().toArray()).toEqual([]);
  });
});
