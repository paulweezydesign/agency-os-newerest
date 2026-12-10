import { describe } from "vitest";
import { createInMemorySyncLogRepository } from "./sync-log-repository";
import { registerSyncLogRepositoryContract } from "./testing/sync-log-repository-contract";

describe("in-memory Monday.com sync log repository", () => {
  registerSyncLogRepositoryContract(createInMemorySyncLogRepository, {
    tenantPrefix: "tenant-",
  });
});
