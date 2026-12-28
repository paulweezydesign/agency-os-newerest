import { describe, expect, it } from "vitest";
import { readWorkerConfig } from "./config";

describe("readWorkerConfig", () => {
  it("needs only MONGODB_URI and fills in the defaults", () => {
    const config = readWorkerConfig({ MONGODB_URI: "mongodb://127.0.0.1:27017/agencyos" });
    expect(config).toMatchObject({
      mongoUri: "mongodb://127.0.0.1:27017/agencyos",
      pollIntervalMs: 1_000,
      leaseMs: 300_000,
      healthPort: null,
    });
    expect(config.workerId).toMatch(/-\d+$/);
  });

  it("reads the optional settings and ignores empty ones", () => {
    expect(
      readWorkerConfig({
        MONGODB_URI: "mongodb://db/agencyos",
        AGENCYOS_WORKER_ID: "worker-a",
        AGENCYOS_WORKER_POLL_MS: "250",
        AGENCYOS_WORKER_LEASE_MS: "",
        AGENCYOS_WORKER_HEALTH_PORT: "8080",
      }),
    ).toEqual({
      mongoUri: "mongodb://db/agencyos",
      workerId: "worker-a",
      pollIntervalMs: 250,
      leaseMs: 300_000,
      healthPort: 8080,
    });
  });

  it("names what is wrong", () => {
    expect(() => readWorkerConfig({})).toThrow(/MONGODB_URI is required/);
    expect(() => readWorkerConfig({ MONGODB_URI: "mongodb://db/x", AGENCYOS_WORKER_LEASE_MS: "10" })).toThrow(
      /AGENCYOS_WORKER_LEASE_MS/,
    );
  });
});
