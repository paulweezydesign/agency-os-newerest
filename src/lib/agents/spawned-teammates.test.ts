import { describe, expect, it } from "vitest";
import { createInMemoryAgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import { createInMemoryClientRepository } from "@/lib/clients/client-repository";
import { createClientService } from "@/lib/clients/client-service";
import { createInMemoryBudgetAlertRepository } from "@/lib/projects/budget-alert-repository";
import { createInMemoryProjectRepository } from "@/lib/projects/project-repository";
import { createProjectService } from "@/lib/projects/project-service";
import { createSpawnService } from "./spawn-service";
import { createInMemorySpawnedAgentRepository } from "./spawned-agent-repository";
import {
  agentNameFromSegment,
  getSpawnedTeammate,
  listSpawnedTeammates,
} from "./spawned-teammates";

const TENANT = "tenant-a";

const setup = async () => {
  const clientService = createClientService(createInMemoryClientRepository());
  const projectService = createProjectService(
    createInMemoryProjectRepository(),
    clientService,
    createInMemoryBudgetAlertRepository(),
  );
  const spawnService = createSpawnService(
    createInMemorySpawnedAgentRepository(),
    projectService,
    createInMemoryAgentActionLogRepository(),
  );
  const timeline = { budget: 1, timelineStart: "2026-09-01", timelineEnd: "2026-10-01" };
  const acme = await clientService.create({ tenantId: TENANT, name: "Acme" });
  const site = await projectService.create({ tenantId: TENANT, clientId: acme.id, name: "Site", ...timeline });
  const other = await clientService.create({ tenantId: "tenant-b", name: "Other" });
  const elsewhere = await projectService.create({ tenantId: "tenant-b", clientId: other.id, name: "Elsewhere", ...timeline });
  const spawn = (tenantId: string, projectId: string, specialization: string) =>
    spawnService.spawn({
      tenantId,
      projectId,
      specialization,
      justification: `Need ${specialization}`,
      createdBy: "project-manager",
      correlationId: "c",
    });
  const motion = await spawn(TENANT, site.id, "motion-design");
  await spawn("tenant-b", elsewhere.id, "copywriting");
  return { clientService, projectService, spawnService, site, motion };
};

describe("spawned teammates", () => {
  it("lists this Tenant's specialists with their Project and Client", async () => {
    const deps = await setup();
    expect(await listSpawnedTeammates(TENANT, deps)).toEqual([
      {
        id: deps.motion.id,
        specialization: "motion-design",
        justification: "Need motion-design",
        projectId: deps.site.id,
        projectName: "Site",
        clientName: "Acme",
      },
    ]);
  });

  it("finds one specialist in this Tenant only", async () => {
    const deps = await setup();
    expect(await getSpawnedTeammate(TENANT, deps.motion.id, deps)).toMatchObject({
      specialization: "motion-design",
      projectName: "Site",
    });
    expect(await getSpawnedTeammate("tenant-b", deps.motion.id, deps)).toBeNull();
  });

  it("decodes a specialist's name from a URL segment", () => {
    expect(agentNameFromSegment("spawned%3Aabc")).toBe("spawned:abc");
    expect(agentNameFromSegment("spawned:abc")).toBe("spawned:abc");
    expect(agentNameFromSegment("design")).toBe("design");
    expect(agentNameFromSegment("bad%E0")).toBe("bad%E0");
  });
});
