import { afterEach, describe, expect, it, vi } from "vitest";
import { createInMemoryAgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import { createInMemoryClientRepository } from "@/lib/clients/client-repository";
import { createClientService } from "@/lib/clients/client-service";
import { createInMemoryBudgetAlertRepository } from "@/lib/projects/budget-alert-repository";
import { createInMemoryProjectRepository } from "@/lib/projects/project-repository";
import { createProjectService } from "@/lib/projects/project-service";
import { createPolicyGateEffects } from "@/lib/policy-gates/effects";
import { createInMemoryPolicyGateRepository } from "@/lib/policy-gates/policy-gate-repository";
import { createPolicyGateService } from "@/lib/policy-gates/policy-gate-service";
import { createInMemoryDepositRequestRepository } from "@/lib/stripe/deposit-request-repository";
import { createInMemoryArtifactRepository } from "./artifact-repository";
import { createArtifactService } from "./artifact-service";
import { handleSendSow } from "./artifacts-api";

const setup = async () => {
  const clients = createClientService(createInMemoryClientRepository());
  const projects = createProjectService(
    createInMemoryProjectRepository(),
    clients,
    createInMemoryBudgetAlertRepository(),
  );
  const actionLogs = createInMemoryAgentActionLogRepository();
  const policyRequest = vi.fn(async (input: { correlationId: string }) => ({
    id: "gate-1",
    tenantId: "tenant-a",
    actionType: "sow_send" as const,
    status: "pending" as const,
    payload: {},
    requestedBy: "operator",
    correlationId: input.correlationId,
    effectRan: false,
    createdAt: new Date().toISOString(),
  }));
  const artifacts = createArtifactService(
    createInMemoryArtifactRepository(),
    projects,
    actionLogs,
    { request: policyRequest },
  );
  const client = await clients.create({
    tenantId: "tenant-a",
    name: "Acme",
  });
  const project = await projects.create({
    tenantId: "tenant-a",
    clientId: client.id,
    name: "Website",
    budget: 10000,
    timelineStart: "2026-09-01",
    timelineEnd: "2026-12-01",
  });

  return { artifacts, actionLogs, policyRequest, project };
};

describe("createArtifactService", () => {
  it("persists brief, sow, and mvp_scaffold artifacts", async () => {
    const { artifacts, project, actionLogs } = await setup();

    const brief = await artifacts.createProjectBrief({
      tenantId: "tenant-a",
      projectId: project.id,
      title: "Brief",
      body: "Goals and constraints",
      correlationId: "corr-brief",
      actorName: "agent-operator",
    });
    const sow = await artifacts.generateSOW({
      tenantId: "tenant-a",
      projectId: project.id,
      title: "SOW",
      body: "Scope and milestones",
      correlationId: "corr-sow",
      actorName: "agent-operator",
    });
    const scaffold = await artifacts.buildMVPScaffold({
      tenantId: "tenant-a",
      projectId: project.id,
      title: "MVP",
      body: "Scaffold outline",
      correlationId: "corr-scaffold",
      actorName: "agent-operator",
    });

    const listed = await artifacts.listByProject("tenant-a", project.id);
    expect(listed.map((item) => item.kind).sort()).toEqual([
      "brief",
      "mvp_scaffold",
      "sow",
    ]);
    expect(brief.kind).toBe("brief");
    expect(sow.kind).toBe("sow");
    expect(scaffold.kind).toBe("mvp_scaffold");

    const logs = await actionLogs.listByCorrelationId("tenant-a", "corr-brief");
    expect(logs[0]?.toolName).toBe("createProjectBrief");
  });

  it("queues SOW send through the policy gate without sending immediately", async () => {
    const { artifacts, project, policyRequest, actionLogs } = await setup();
    const sow = await artifacts.generateSOW({
      tenantId: "tenant-a",
      projectId: project.id,
      title: "SOW",
      body: "Scope",
      correlationId: "corr-sow",
      actorName: "agent-operator",
    });

    const result = await artifacts.sendSowToClient({
      tenantId: "tenant-a",
      projectId: project.id,
      artifactId: sow.id,
      correlationId: "corr-send",
      actorName: "agent-operator",
    });

    expect(result).toEqual({ gateId: "gate-1", status: "pending" });
    expect(policyRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        actionType: "sow_send",
        projectId: project.id,
        payload: expect.objectContaining({ artifactId: sow.id }),
      }),
    );

    const logs = await actionLogs.listByCorrelationId("tenant-a", "corr-send");
    expect(logs[0]).toMatchObject({
      toolName: "sendSowToClient",
      status: "success",
    });
  });

  it("logs actionable errors when SOW send fails", async () => {
    const { artifacts, project, policyRequest, actionLogs } = await setup();
    policyRequest.mockRejectedValueOnce(new Error("Policy gate unavailable"));
    const sow = await artifacts.generateSOW({
      tenantId: "tenant-a",
      projectId: project.id,
      title: "SOW",
      body: "Scope",
      correlationId: "corr-sow-fail",
      actorName: "agent-operator",
    });

    await expect(
      artifacts.sendSowToClient({
        tenantId: "tenant-a",
        projectId: project.id,
        artifactId: sow.id,
        correlationId: "corr-send-fail",
        actorName: "agent-operator",
      }),
    ).rejects.toThrow("Policy gate unavailable");

    const logs = await actionLogs.listByCorrelationId(
      "tenant-a",
      "corr-send-fail",
    );
    expect(logs[0]).toMatchObject({
      toolName: "sendSowToClient",
      status: "error",
      output: { error: "Policy gate unavailable" },
    });
  });
});

describe("sendSowToClient through the real policy gate service", () => {
  const TENANT = "tenant-a";
  const operator = { user: { id: "operator-1", role: "agent-operator", tenantId: TENANT } } as const;

  const world = async (contactEmail?: string) => {
    const clientRepository = createInMemoryClientRepository();
    const projectRepository = createInMemoryProjectRepository();
    const artifactRepository = createInMemoryArtifactRepository();
    const clients = createClientService(clientRepository);
    const projects = createProjectService(projectRepository, clients, createInMemoryBudgetAlertRepository());
    const actionLogs = createInMemoryAgentActionLogRepository();
    const gates = createInMemoryPolicyGateRepository();
    const effects = createPolicyGateEffects({
      resend: () => { throw new Error("No provider call when a send is requested"); },
      stripe: () => { throw new Error("No provider call when a send is requested"); },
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
    const sow = await service.generateSOW({ tenantId: TENANT, projectId: project.id, title: "Website SOW",
      body: "Scope and price", correlationId: "corr-sow", actorName: "agent-operator" });
    const send = () => handleSendSow({ session: operator, service, projectId: project.id,
      body: { artifactId: sow.id } });
    return { gates, actionLogs, send };
  };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("stores the recipient, subject and body in the gate", async () => {
    const { gates, send } = await world("owner@acme.test");

    const result = await send();

    expect(result).toMatchObject({ status: 200, body: { status: "pending" } });
    const gateId = result.status === 200 ? result.body.gateId : "";
    expect((await gates.getByTenantAndId(TENANT, gateId))?.payload).toMatchObject({
      to: "owner@acme.test", subject: "Statement of work: Website SOW", body: "Scope and price" });
  });

  it("refuses with 400 and queues nothing when the Client has no contact email", async () => {
    const { gates, send } = await world();

    expect(await send()).toEqual({ status: 400, body: { error: "The Project's Client has no contact email." } });
    expect(await gates.listByTenant(TENANT)).toEqual([]);
  });

  it("answers 200 with the stored gate when its sendSowToClient entry cannot be written", async () => {
    const { gates, actionLogs, send } = await world("owner@acme.test");
    const append = actionLogs.append.bind(actionLogs);
    // Only the send's success entry fails, and only after a round trip, as a
    // driver's write does, so the send has to wait for it before answering.
    vi.spyOn(actionLogs, "append").mockImplementation(async (entry) => {
      if (entry.toolName !== "sendSowToClient" || entry.status !== "success") return append(entry);
      await new Promise((resolve) => setTimeout(resolve, 0));
      throw Object.assign(new Error("connect to db-host:27017 failed"), { name: "MongoNetworkError" });
    });
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const result = await send();

    // A 200 leaves the operator nothing to retry, so the Project keeps one gate.
    const stored = await gates.listByTenant(TENANT);
    expect(stored).toEqual([expect.objectContaining({ actionType: "sow_send", status: "pending" })]);
    expect(result).toEqual({ status: 200, body: { gateId: stored[0]!.id, status: "pending" } });
    expect((await actionLogs.listByCorrelationId(TENANT, stored[0]!.correlationId)).map((entry) => entry.toolName))
      .toEqual(["policyGates.request"]);
    expect(logged.mock.calls.flat().join(" ")).toBe(
      `[policy-gates] gate ${stored[0]!.id} is recorded, but the sendSowToClient entry failed: MongoNetworkError`);
  });
});
