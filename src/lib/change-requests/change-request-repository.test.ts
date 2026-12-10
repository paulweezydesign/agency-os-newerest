import { describe } from "vitest";
import { createInMemoryChangeRequestRepository } from "./change-request-repository";
import { registerChangeRequestRepositoryContract } from "./testing/change-request-repository-contract";

describe("in-memory change request repository", () => {
  registerChangeRequestRepositoryContract(
    createInMemoryChangeRequestRepository,
    { tenantId: "tenant-a", otherTenantId: "tenant-b" },
  );
});
