import { revalidatePath } from "next/cache";
import { afterEach, describe, expect, it, vi } from "vitest";
import { auth } from "@/auth";
import { createInMemoryAgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import type { AuthSession } from "@/lib/auth/session-context";
import { createInMemoryClientRepository } from "@/lib/clients/client-repository";
import { createClientService } from "@/lib/clients/client-service";
import { createPolicyGateEffects } from "@/lib/policy-gates/effects";
import { createInMemoryPolicyGateRepository } from "@/lib/policy-gates/policy-gate-repository";
import { createPolicyGateService } from "@/lib/policy-gates/policy-gate-service";
import { createInMemoryArtifactRepository } from "@/lib/project-artifacts/artifact-repository";
import { createArtifactService, type ArtifactService } from "@/lib/project-artifacts/artifact-service";
import { createInMemoryBudgetAlertRepository } from "@/lib/projects/budget-alert-repository";
import { createInMemoryProjectRepository } from "@/lib/projects/project-repository";
import { createProjectService } from "@/lib/projects/project-service";
import { createInMemoryDepositRequestRepository } from "@/lib/stripe/deposit-request-repository";

const mocks = vi.hoisted(() => ({ service: undefined as ArtifactService | undefined }));

vi.mock("@/auth", () => ({ auth: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/project-artifacts/get-artifact-service", () => ({
  getArtifactService: async () => mocks.service!,
}));

import { sendSowAction } from "./actions";

const TENANT = "tenant-default";
const operator = {
  user: { id: "user-operator", role: "agent-operator", tenantId: TENANT },
} satisfies AuthSession;

const signIn = (session: AuthSession) => {
  vi.mocked(auth as unknown as () => Promise<AuthSession>).mockResolvedValue(session);
};

const noProviderCall = () => {
  throw new Error("Requesting a SOW send never calls a provider");
};

const createWorld = async (contactEmail?: string) => {
  const clientRepository = createInMemoryClientRepository();
  const projectRepository = createInMemoryProjectRepository();
  const artifactRepository = createInMemoryArtifactRepository();
  const clients = createClientService(clientRepository);
  const projects = createProjectService(projectRepository, clients, createInMemoryBudgetAlertRepository());
  const actionLogs = createInMemoryAgentActionLogRepository();
  const gates = createInMemoryPolicyGateRepository();
  const effects = createPolicyGateEffects({
    resend: noProviderCall,
    stripe: noProviderCall,
    artifacts: artifactRepository,
    projects: projectRepository,
    clients: clientRepository,
    depositRequests: createInMemoryDepositRequestRepository(),
    env: {},
  });
  const policyGates = createPolicyGateService(gates, actionLogs, effects.run, undefined,
    effects.prepare, effects.resolveRequest);
  const service = createArtifactService(artifactRepository, projects, actionLogs, policyGates);
  const client = await clients.create({ tenantId: TENANT, name: "Acme", contactEmail });
  const project = await projects.create({ tenantId: TENANT, clientId: client.id, name: "Website",
    budget: 10000, timelineStart: "2026-09-01", timelineEnd: "2026-12-01" });
  const create = (kind: "sow" | "brief") =>
    (kind === "sow" ? service.generateSOW : service.createProjectBrief)({ tenantId: TENANT,
      projectId: project.id, title: "Website SOW", body: "Scope and price", correlationId: "corr-artifact",
      actorName: "agent-operator" });
  mocks.service = service;
  return { gates, project, create };
};

describe("sendSowAction", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("says the send is waiting for approval and refreshes both pages", async () => {
    signIn(operator);
    const { gates, project, create } = await createWorld("owner@acme.test");
    const sow = await create("sow");

    const result = await sendSowAction(project.id, sow.id);

    expect(result).toEqual({ success: "SOW queued for approval. Nothing is sent until it is approved." });
    const [gate] = await gates.listByTenant(TENANT);
    expect(gate).toMatchObject({ actionType: "sow_send", status: "pending", effectRan: false });
    expect(revalidatePath).toHaveBeenCalledWith(`/dashboard/projects/${project.id}`);
    expect(revalidatePath).toHaveBeenCalledWith("/dashboard/policy-gates");
  });

  it("returns the refusal when the Client has no contact email, and queues nothing", async () => {
    signIn(operator);
    const { gates, project, create } = await createWorld();
    const sow = await create("sow");

    const result = await sendSowAction(project.id, sow.id);

    expect(result).toEqual({ error: "The Project's Client has no contact email." });
    expect(await gates.listByTenant(TENANT)).toEqual([]);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("refuses an artifact that is not a SOW", async () => {
    signIn(operator);
    const { gates, project, create } = await createWorld("owner@acme.test");
    const brief = await create("brief");

    expect(await sendSowAction(project.id, brief.id)).toEqual({
      error: "Only SOW artifacts can be sent to a Client",
    });
    expect(await gates.listByTenant(TENANT)).toEqual([]);
  });

  it("refuses a Client", async () => {
    signIn({ user: { ...operator.user, role: "client" } });
    const { gates, project, create } = await createWorld("owner@acme.test");
    const sow = await create("sow");

    expect(await sendSowAction(project.id, sow.id)).toEqual({ error: "Forbidden" });
    expect(await gates.listByTenant(TENANT)).toEqual([]);
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});
