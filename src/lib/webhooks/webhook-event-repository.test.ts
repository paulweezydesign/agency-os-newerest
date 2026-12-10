import { describe } from "vitest";
import { createInMemoryWebhookEventRepository } from "./webhook-event-repository";
import { registerWebhookEventRepositoryContract } from "./testing/webhook-event-repository-contract";

describe("in-memory webhook event repository", () => {
  registerWebhookEventRepositoryContract(createInMemoryWebhookEventRepository, {
    eventPrefix: "event-",
  });
});
