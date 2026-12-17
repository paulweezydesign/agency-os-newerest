import { describe, expect, it } from "vitest";
import { RequestContext } from "@mastra/core/request-context";
import { createInMemoryAgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import { createInMemoryClientRepository } from "@/lib/clients/client-repository";
import { createClientService } from "@/lib/clients/client-service";
import { createInMemoryBudgetAlertRepository } from "@/lib/projects/budget-alert-repository";
import { createInMemoryProjectRepository } from "@/lib/projects/project-repository";
import { createProjectService } from "@/lib/projects/project-service";
import { createProjectManagerAgent } from "../agents/project-manager";
import { createFindProjectsTool } from "./project-lookup-tools";
import { PROJECT_MANAGER_AGENT_NAME } from "./task-tools";

const TENANT = "tenant-default";

const setup = async () => {
  const clientService = createClientService(createInMemoryClientRepository());
  const projectService = createProjectService(
    createInMemoryProjectRepository(),
    clientService,
    createInMemoryBudgetAlertRepository(),
  );
  const actionLogs = createInMemoryAgentActionLogRepository();
  const weezy = await clientService.create({ tenantId: TENANT, name: "Paul Weezy Design" });
  const tutus = await clientService.create({ tenantId: TENANT, name: "Ashleys tutus" });
  const other = await clientService.create({ tenantId: "tenant-other", name: "Other" });
  const timeline = { budget: 5000, timelineStart: "2026-12-01", timelineEnd: "2026-12-31" };
  const brand = await projectService.create({
    tenantId: TENANT,
    clientId: weezy.id,
    name: "Brand refresh with deliverables",
    ...timeline,
  });
  const shop = await projectService.create({
    tenantId: TENANT,
    clientId: tutus.id,
    name: "Ashleys tutus",
    ...timeline,
  });
  await projectService.create({
    tenantId: "tenant-other",
    clientId: other.id,
    name: "Brand refresh elsewhere",
    ...timeline,
  });
  const tool = createFindProjectsTool({ clientService, projectService, actionLogs });
  return { tool, actionLogs, brand, shop, weezy };
};

const context = (correlationId: string) => {
  const requestContext = new RequestContext();
  requestContext.set("tenantId", TENANT);
  requestContext.set("correlationId", correlationId);
  return { requestContext } as never;
};

describe("findProjects tool", () => {
  it("finds a Project by words from its name, in this Tenant only", async () => {
    const { tool, brand, weezy } = await setup();
    const result = await tool.execute!({ query: "brand refresh" }, context("c1"));
    expect(result).toEqual({
      projects: [
        {
          projectId: brand.id,
          name: "Brand refresh with deliverables",
          clientId: weezy.id,
          clientName: "Paul Weezy Design",
        },
      ],
    });
  });

  it("finds a Project by its Client's name, whatever the spelling of spaces and case", async () => {
    const { tool, brand } = await setup();
    const result = await tool.execute!({ query: "paul-weezy-design" }, context("c2"));
    expect(result).toMatchObject({ projects: [{ projectId: brand.id }] });
  });

  it("lists every Project in the Tenant without a query and logs the call", async () => {
    const { tool, actionLogs, brand, shop } = await setup();
    const result = (await tool.execute!({}, context("c3"))) as {
      projects: { projectId: string }[];
    };
    expect(result.projects.map((p) => p.projectId).sort()).toEqual(
      [brand.id, shop.id].sort(),
    );
    const logs = await actionLogs.listByCorrelationId(TENANT, "c3");
    expect(logs).toEqual([
      expect.objectContaining({
        agentName: PROJECT_MANAGER_AGENT_NAME,
        toolName: "findProjects",
        status: "success",
      }),
    ]);
  });

  it("returns no Projects when nothing matches", async () => {
    const { tool } = await setup();
    expect(await tool.execute!({ query: "nonexistent" }, context("c4"))).toEqual({
      projects: [],
    });
  });
});

describe("Project Manager agent", () => {
  it("has findProjects when it is given the Client service", async () => {
    const { actionLogs } = await setup();
    const clientService = createClientService(createInMemoryClientRepository());
    const projectService = createProjectService(
      createInMemoryProjectRepository(),
      clientService,
      createInMemoryBudgetAlertRepository(),
    );
    const agent = createProjectManagerAgent({
      taskService: {} as never,
      projectService,
      clientService,
      github: {} as never,
      actionLogs,
      model: "openai/gpt-4o-mini",
    });
    const tools = await agent.listTools();
    expect(Object.keys(tools)).toContain("findProjects");
  });
});
