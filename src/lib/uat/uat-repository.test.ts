import { describe } from "vitest";
import { registerUatRepositoryContract } from "./testing/uat-repository-contract";
import { createInMemoryUatRepository } from "./uat-repository";

describe("in-memory UAT repository", () => {
  registerUatRepositoryContract({
    createRepository: createInMemoryUatRepository,
    tenantId: "tenant-a",
    otherTenantId: "tenant-b",
  });
});
