import { describe } from "vitest";
import { createInMemoryDesignReviewRepository } from "./design-review-repository";
import { registerDesignReviewRepositoryContract } from "./testing/design-review-repository-contract";

describe("in-memory design review repository", () => {
  registerDesignReviewRepositoryContract(
    createInMemoryDesignReviewRepository,
    { tenantId: "tenant-a", otherTenantId: "tenant-b" },
  );
});
