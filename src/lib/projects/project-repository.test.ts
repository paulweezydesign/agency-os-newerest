import { describe } from "vitest";
import { createInMemoryProjectRepository } from "./project-repository";
import { registerProjectDepositContract } from "./testing/project-deposit-contract";

describe("in-memory project repository Deposits", () => {
  registerProjectDepositContract(createInMemoryProjectRepository, {
    tenantId: "tenant-a",
    otherTenantId: "tenant-b",
  });
});
