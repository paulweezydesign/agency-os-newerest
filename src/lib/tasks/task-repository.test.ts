import { describe } from "vitest";
import { createInMemoryTaskRepository } from "./task-repository";
import { registerTaskRepositoryContract } from "./testing/task-repository-contract";

describe("in-memory Task repository", () => {
  registerTaskRepositoryContract(createInMemoryTaskRepository, {
    tenantPrefix: "tenant-",
    missingId: "4f1c2d3e4a5b6c7d8e9f0a1b",
  });
});
