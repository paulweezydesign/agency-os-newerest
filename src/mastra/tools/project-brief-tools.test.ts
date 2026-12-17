import { describe, expect, it, vi } from "vitest";
import { RequestContext } from "@mastra/core/request-context";
import { createInMemoryAgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import { createInMemoryClientRepository } from "@/lib/clients/client-repository";
import { createClientService } from "@/lib/clients/client-service";
import { createInMemoryArtifactRepository } from "@/lib/project-artifacts/artifact-repository";
import { createArtifactService } from "@/lib/project-artifacts/artifact-service";
import { createInMemoryBudgetAlertRepository } from "@/lib/projects/budget-alert-repository";
import { createInMemoryProjectRepository } from "@/lib/projects/project-repository";
import { createProjectService } from "@/lib/projects/project-service";
import { createProjectManagerAgent } from "../agents/project-manager";
import { createReadProjectDocumentsTool } from "./project-brief-tools";
import { PROJECT_MANAGER_AGENT_NAME } from "./task-tools";

const TENANT = "tenant-default";

const setup = async () => {
  const clients = createClientService(createInMemoryClientRepository());
  const projects = createProjectService(
    createInMemoryProjectRepository(),
    clients,
    createInMemoryBudgetAlertRepository(),
  );
  const actionLogs = createInMemoryAgentActionLogRepository();
  const artifactService = createArtifactService(
    createInMemoryArtifactRepository(),
    projects,
    actionLogs,
    { request: vi.fn() as never },
  );
  const client = await clients.create({ tenantId: TENANT, name: "Paul Weezy Design" });
  const project = await projects.create({
    tenantId: TENANT,
    clientId: client.id,
    name: "Brand refresh with deliverables",
    budget: 8000,
    timelineStart: "2026-12-01",
    timelineEnd: "2027-01-15",
  });
  const write = { tenantId: TENANT, projectId: project.id, correlationId: "seed", actorName: "admin" };
  await artifactService.createProjectBrief({
    ...write,
    title: "project brief for brand refresh",
    body: "Deliverables:\n1. Logo refresh\n2. Color palette",
  });
  await artifactService.generateSOW({ ...write, title: "SOW", body: "Scope of work" });
  const tool = createReadProjectDocumentsTool({ artifactService, actionLogs });
  return { tool, actionLogs, project, artifactService, projects, clients };
};

const context = (tenantId: string, correlationId: string) => {
  const requestContext = new RequestContext();
  requestContext.set("tenantId", tenantId);
  requestContext.set("correlationId", correlationId);
  return { requestContext } as never;
};

describe("readProjectDocuments tool", () => {
  it("returns the Project's brief with its body when asked for briefs", async () => {
    const { tool, project } = await setup();
    const result = await tool.execute!(
      { projectId: project.id, kind: "brief" },
      context(TENANT, "c1"),
    );
    expect(result).toEqual({
      documents: [
        expect.objectContaining({
          kind: "brief",
          title: "project brief for brand refresh",
          body: "Deliverables:\n1. Logo refresh\n2. Color palette",
        }),
      ],
    });
  });

  it("returns every kind without a filter and logs titles only", async () => {
    const { tool, project, actionLogs } = await setup();
    const result = (await tool.execute!(
      { projectId: project.id },
      context(TENANT, "c2"),
    )) as { documents: { kind: string }[] };
    expect(result.documents.map((d) => d.kind).sort()).toEqual(["brief", "sow"]);

    const [log] = await actionLogs.listByCorrelationId(TENANT, "c2");
    expect(log).toMatchObject({
      agentName: PROJECT_MANAGER_AGENT_NAME,
      toolName: "readProjectDocuments",
      status: "success",
      projectId: project.id,
    });
    expect(JSON.stringify(log.output)).not.toContain("Logo refresh");
  });

  it("returns nothing for a Project in another Tenant", async () => {
    const { tool, project } = await setup();
    expect(
      await tool.execute!({ projectId: project.id }, context("tenant-other", "c3")),
    ).toEqual({ documents: [] });
  });

  it("is on the Project Manager agent when it is given the Artifact service", async () => {
    const { artifactService, projects, clients, actionLogs } = await setup();
    const agent = createProjectManagerAgent({
      taskService: {} as never,
      projectService: projects,
      clientService: clients,
      artifactService,
      github: {} as never,
      actionLogs,
      model: "openai/gpt-4o-mini",
    });
    expect(Object.keys(await agent.listTools())).toEqual(
      expect.arrayContaining(["findProjects", "readProjectDocuments"]),
    );
  });
});
