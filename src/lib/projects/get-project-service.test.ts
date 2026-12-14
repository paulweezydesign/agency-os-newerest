import { describe, expect, it, vi } from "vitest";
import { createInMemoryAgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import { createInMemoryClientRepository } from "@/lib/clients/client-repository";
import { createInMemoryBudgetAlertRepository } from "./budget-alert-repository";
import { createInMemoryProjectRepository } from "./project-repository";

// Stands in for the agentactionlogs collection, so the test needs no database.
const stored = vi.hoisted(() => ({
  log: undefined as ReturnType<typeof createInMemoryAgentActionLogRepository> | undefined,
  clients: undefined as ReturnType<typeof createInMemoryClientRepository> | undefined,
}));

vi.mock("@/lib/db/mongodb", () => ({ connectMongo: async () => ({ ready: true }) }));
vi.mock("@/lib/agent-action-logs/mongoose-agent-action-log-repository", () => ({
  createMongooseAgentActionLogRepository: () => stored.log!,
}));
vi.mock("@/lib/clients/mongoose-client-repository", () => ({
  createMongooseClientRepository: () => stored.clients!,
}));
vi.mock("./mongoose-project-repository", () => ({
  createMongooseProjectRepository: createInMemoryProjectRepository,
}));
vi.mock("./mongoose-budget-alert-repository", () => ({
  createMongooseBudgetAlertRepository: createInMemoryBudgetAlertRepository,
}));

import { getClientService } from "@/lib/clients/get-client-service";
import { getProjectService } from "./get-project-service";

describe("getClientService and getProjectService", () => {
  it("write their entries to the stored audit log, not to memory", async () => {
    stored.log = createInMemoryAgentActionLogRepository();
    stored.clients = createInMemoryClientRepository();
    const actor = { actorName: "agent-operator", correlationId: "corr-wiring" };

    const client = await (await getClientService()).create({
      tenantId: "tenant-a", name: "Acme Co", ...actor,
    });
    await (await getProjectService()).create({
      tenantId: "tenant-a", clientId: client.id, name: "Website", budget: 1,
      timelineStart: "2026-09-01", timelineEnd: "2026-12-01", ...actor,
    });

    const logged = await stored.log.listByCorrelationId("tenant-a", "corr-wiring");
    expect(logged.map((entry) => entry.toolName)).toEqual(["clients.create", "projects.create"]);
  });
});
