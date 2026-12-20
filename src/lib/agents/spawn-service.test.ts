import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createInMemoryAgentActionLogRepository,
  type AgentActionLogRepository,
} from "@/lib/agent-action-logs/agent-action-log-repository";
import { createInMemoryClientRepository } from "@/lib/clients/client-repository";
import { createClientService } from "@/lib/clients/client-service";
import { createInMemoryBudgetAlertRepository } from "@/lib/projects/budget-alert-repository";
import { createInMemoryProjectRepository } from "@/lib/projects/project-repository";
import { createProjectService } from "@/lib/projects/project-service";
import { SPAWN_CAP_PER_PROJECT } from "./seed-roster";
import { createSpawnService, SpawnCapExceededError } from "./spawn-service";
import { createInMemorySpawnedAgentRepository } from "./spawned-agent-repository";

const setup = async () => {
  const clients = createClientService(createInMemoryClientRepository());
  const projects = createProjectService(
    createInMemoryProjectRepository(),
    clients,
    createInMemoryBudgetAlertRepository(),
  );
  const actionLogs = createInMemoryAgentActionLogRepository();
  const spawn = createSpawnService(
    createInMemorySpawnedAgentRepository(),
    projects,
    actionLogs,
  );
  const client = await clients.create({
    tenantId: "tenant-a",
    name: "Acme",
  });
  const project = await projects.create({
    tenantId: "tenant-a",
    clientId: client.id,
    name: "Site",
    budget: 1,
    timelineStart: "2026-09-01",
    timelineEnd: "2026-10-01",
  });
  return { spawn, actionLogs, project };
};

describe("createSpawnService", () => {
  it("spawns a dynamic teammate with logged justification", async () => {
    const { spawn, actionLogs, project } = await setup();

    const agent = await spawn.spawn({
      tenantId: "tenant-a",
      projectId: project.id,
      specialization: "performance-engineer",
      justification: "Need Lighthouse budget work",
      createdBy: "project-manager",
      correlationId: "corr-spawn",
    });

    expect(agent.specialization).toBe("performance-engineer");
    expect(agent.justification).toBe("Need Lighthouse budget work");
    const logs = await actionLogs.listByCorrelationId("tenant-a", "corr-spawn");
    expect(logs[0]).toMatchObject({
      toolName: "spawnTeammate",
      status: "success",
    });
  });

  it("enforces the spawn cap of 10 per project", async () => {
    const { spawn, project } = await setup();

    for (let i = 0; i < SPAWN_CAP_PER_PROJECT; i += 1) {
      await spawn.spawn({
        tenantId: "tenant-a",
        projectId: project.id,
        specialization: `spec-${i}`,
        justification: `reason-${i}`,
        createdBy: "project-manager",
        correlationId: `corr-${i}`,
      });
    }

    await expect(
      spawn.spawn({
        tenantId: "tenant-a",
        projectId: project.id,
        specialization: "one-more",
        justification: "overflow",
        createdBy: "project-manager",
        correlationId: "corr-overflow",
      }),
    ).rejects.toThrow(/cap of 10/i);

    expect(await spawn.countByProject("tenant-a", project.id)).toBe(10);
  });
});

describe("createSpawnService when the audit log cannot be written", () => {
  /**
   * From here on every append fails as a database write does: a round trip
   * later, so a spawn has to wait for it, and with a host in its message.
   */
  const failAppends = (actionLogs: AgentActionLogRepository) => {
    vi.spyOn(actionLogs, "append").mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      throw Object.assign(new Error("connection to db.example.test:27017 closed"), { name: "MongoNetworkError" });
    });
    return vi.spyOn(console, "error").mockImplementation(() => undefined);
  };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const atTheCap = async () => {
    const deps = await setup();
    for (let i = 0; i < SPAWN_CAP_PER_PROJECT; i += 1) {
      await deps.spawn.spawn({
        tenantId: "tenant-a",
        projectId: deps.project.id,
        specialization: `spec-${i}`,
        justification: `reason-${i}`,
        createdBy: "project-manager",
        correlationId: `corr-${i}`,
      });
    }
    return deps;
  };

  it("refuses a spawn over the cap with its own error, not the error entry's", async () => {
    const { spawn, actionLogs, project } = await atTheCap();
    const logged = failAppends(actionLogs);

    const failure = await spawn
      .spawn({
        tenantId: "tenant-a",
        projectId: project.id,
        specialization: "one-more",
        justification: "overflow",
        createdBy: "project-manager",
        correlationId: "corr-down-cap",
      })
      .then(() => undefined, (error: unknown) => error);

    expect(failure).toBeInstanceOf(SpawnCapExceededError);
    expect(await spawn.countByProject("tenant-a", project.id)).toBe(SPAWN_CAP_PER_PROJECT);
    expect(logged.mock.calls).toEqual([
      [
        "[agents] project-manager spawnTeammate failed and its error entry was not written (correlation corr-down-cap): MongoNetworkError",
      ],
    ]);
  });

  it("still writes the cap's error entry when the log works, and refuses with its own error", async () => {
    const { spawn, actionLogs, project } = await atTheCap();
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);

    await expect(
      spawn.spawn({
        tenantId: "tenant-a",
        projectId: project.id,
        specialization: "one-more",
        justification: "overflow",
        createdBy: "project-manager",
        correlationId: "corr-cap",
      }),
    ).rejects.toBeInstanceOf(SpawnCapExceededError);

    expect(await actionLogs.listByCorrelationId("tenant-a", "corr-cap")).toEqual([
      expect.objectContaining({
        agentName: "project-manager",
        toolName: "spawnTeammate",
        status: "error",
        projectId: project.id,
        output: { error: `Spawn cap ${SPAWN_CAP_PER_PROJECT} reached` },
      }),
    ]);
    expect(logged).not.toHaveBeenCalled();
  });
});
