import { describe } from "vitest";
import { createInMemoryDepositRequestRepository } from "./deposit-request-repository";
import { registerDepositRequestRepositoryContract } from "./testing/deposit-request-repository-contract";

describe("in-memory Deposit request repository", () => {
  registerDepositRequestRepositoryContract(createInMemoryDepositRequestRepository, {
    tenantId: "tenant-a",
    otherTenantId: "tenant-b",
  });
});
