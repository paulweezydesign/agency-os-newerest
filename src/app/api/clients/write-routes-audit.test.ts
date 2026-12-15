import { describe, expect, it, vi } from "vitest";
import { auth } from "@/auth";
import {
  createInMemoryAgentActionLogRepository,
  type AgentActionLogRepository,
} from "@/lib/agent-action-logs/agent-action-log-repository";
import type { AuthSession } from "@/lib/auth/session-context";
import { createClientPipelineService } from "@/lib/client-pipeline/client-pipeline-service";
import { createInMemoryClientRepository } from "@/lib/clients/client-repository";
import { createClientService, type ClientService } from "@/lib/clients/client-service";
import { createInMemoryPolicyGateRepository } from "@/lib/policy-gates/policy-gate-repository";
import { createPolicyGateService } from "@/lib/policy-gates/policy-gate-service";
import { createInMemoryBudgetAlertRepository } from "@/lib/projects/budget-alert-repository";
import { createInMemoryProjectRepository } from "@/lib/projects/project-repository";
import { createProjectService, type ProjectService } from "@/lib/projects/project-service";

const world = vi.hoisted(() => ({
  actionLogs: undefined as AgentActionLogRepository | undefined,
  clients: undefined as ClientService | undefined,
  projects: undefined as ProjectService | undefined,
}));

vi.mock("@/auth", () => ({ auth: vi.fn() }));
vi.mock("@/lib/agent-action-logs/mongoose-agent-action-log-repository", () => ({
  createMongooseAgentActionLogRepository: () => world.actionLogs!,
}));
vi.mock("@/lib/clients/get-client-service", () => ({ getClientService: async () => world.clients! }));
vi.mock("@/lib/projects/get-project-service", () => ({ getProjectService: async () => world.projects! }));
vi.mock("@/lib/client-pipeline/get-client-pipeline-service", () => ({
  getClientPipelineService: async () => createClientPipelineService({
    clients: world.clients!,
    policyGates: createPolicyGateService(createInMemoryPolicyGateRepository(), world.actionLogs!,
      async () => { throw new Error("No effect runs here"); }),
  }),
}));

import * as clientsRoute from "./route";
import * as pipelineRoute from "./[clientId]/pipeline/route";
import * as clientProjectsRoute from "./[clientId]/projects/route";
import * as githubRoute from "../projects/[projectId]/github/route";
import * as spendRoute from "../projects/[projectId]/spend/route";

const TENANT = "tenant-synthetic";

type Ids = { clientId: string; projectId: string };

const setUp = async () => {
  world.actionLogs = createInMemoryAgentActionLogRepository();
  world.clients = createClientService(createInMemoryClientRepository(), world.actionLogs);
  world.projects = createProjectService(createInMemoryProjectRepository(), world.clients,
    createInMemoryBudgetAlertRepository(), undefined, world.actionLogs);
  const session: AuthSession = { user: { id: "user-1", role: "admin", tenantId: TENANT } };
  vi.mocked(auth).mockResolvedValue(session as never);
  const client = await world.clients.create({ tenantId: TENANT, name: "Acme", contactEmail: "lead@acme.test" });
  const project = await world.projects.create({ tenantId: TENANT, clientId: client.id, name: "Website",
    budget: 1000, timelineStart: "2026-09-01", timelineEnd: "2026-12-01" });
  return { client, project };
};

const post = (correlationId: string, body: unknown) => new Request("http://localhost/api/test", {
  method: "POST",
  headers: { "content-type": "application/json", "x-correlation-id": correlationId },
  body: JSON.stringify(body),
});

const params = (values: Record<string, string>) => ({ params: Promise.resolve(values) }) as never;

describe("Client and Project write routes", () => {
  it.each([
    ["POST /api/clients", "clients.create",
      () => clientsRoute.POST(post("corr-route", { name: "Beta" }))],
    ["POST /api/clients/:id/projects", "projects.create",
      (ids: Ids) => clientProjectsRoute.POST(post("corr-route", { name: "App", budget: 5,
        timelineStart: "2026-09-01", timelineEnd: "2026-12-01" }), params({ clientId: ids.clientId }))],
    ["POST /api/clients/:id/pipeline", "clientPipeline.run",
      (ids: Ids) => pipelineRoute.POST(post("corr-route", { leadScore: 39 }), params({ clientId: ids.clientId }))],
    ["POST /api/projects/:id/spend", "projects.recordSpend",
      (ids: Ids) => spendRoute.POST(post("corr-route", { amount: 5 }), params({ projectId: ids.projectId }))],
    ["POST /api/projects/:id/github", "projects.bindGithubRepo",
      (ids: Ids) => githubRoute.POST(post("corr-route", { githubRepo: "acme/site" }), params({ projectId: ids.projectId }))],
  ])("%s writes %s with the session's role and the request's correlation id", async (_route, toolName, call) => {
    const { client, project } = await setUp();

    const response = await call({ clientId: client.id, projectId: project.id });

    expect(response.status).toBeLessThan(300);
    expect(await world.actionLogs!.listByCorrelationId(TENANT, "corr-route")).toEqual([
      expect.objectContaining({ tenantId: TENANT, agentName: "admin", toolName, status: "success" }),
    ]);
  });
});
