import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { DEFAULT_TENANT_ID } from "@/lib/auth/seed-users";
import { createInMemoryAgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import { createClientPipelineService } from "@/lib/client-pipeline/client-pipeline-service";
import { createInMemoryClientRepository } from "@/lib/clients/client-repository";
import { createClientService } from "@/lib/clients/client-service";
import {
  createDemoEffectRunner,
  createDemoEffectStore,
} from "@/lib/policy-gates/effects.fake";
import { createInMemoryPolicyGateRepository } from "@/lib/policy-gates/policy-gate-repository";
import { createPolicyGateService } from "@/lib/policy-gates/policy-gate-service";
import { createInMemoryArtifactRepository } from "@/lib/project-artifacts/artifact-repository";
import { createArtifactService } from "@/lib/project-artifacts/artifact-service";
import { createInMemoryBudgetAlertRepository } from "@/lib/projects/budget-alert-repository";
import { createInMemoryProjectRepository } from "@/lib/projects/project-repository";
import { createProjectService } from "@/lib/projects/project-service";

/** Lead → onboard and brief → SOW → scaffold, end to end on in-memory repositories. */
const runDemoPaths = async (tenantId: string = DEFAULT_TENANT_ID) => {
  const actionLogs = createInMemoryAgentActionLogRepository();
  const clients = createClientService(createInMemoryClientRepository());
  const projects = createProjectService(
    createInMemoryProjectRepository(),
    clients,
    createInMemoryBudgetAlertRepository(),
  );
  const effects = createDemoEffectStore();
  const policyGates = createPolicyGateService(
    createInMemoryPolicyGateRepository(),
    actionLogs,
    createDemoEffectRunner(effects),
  );
  const pipeline = createClientPipelineService({ clients, policyGates });
  const artifacts = createArtifactService(
    createInMemoryArtifactRepository(),
    projects,
    actionLogs,
    policyGates,
  );

  const lead = await clients.create({
    tenantId,
    name: "Demo Lead Co",
    contactEmail: "lead@demo.example",
  });

  const pipelineResult = await pipeline.run({
    tenantId,
    clientId: lead.id,
    leadScore: 92,
    contactEmail: "lead@demo.example",
    requestedBy: "demo-script",
    correlationId: randomUUID(),
  });

  const project = await projects.create({
    tenantId,
    clientId: lead.id,
    name: "Demo Delivery",
    budget: 12_000,
    timelineStart: "2026-02-01",
    timelineEnd: "2026-05-01",
  });

  await artifacts.createProjectBrief({
    tenantId,
    projectId: project.id,
    title: "Demo brief",
    body: "Scope a marketing MVP.",
    correlationId: randomUUID(),
    actorName: "demo-script",
  });

  const sow = await artifacts.generateSOW({
    tenantId,
    projectId: project.id,
    title: "Demo SOW",
    body: "Fixed-scope MVP with portal reviews.",
    correlationId: randomUUID(),
    actorName: "demo-script",
  });

  await artifacts.buildMVPScaffold({
    tenantId,
    projectId: project.id,
    title: "Demo scaffold",
    body: "Next.js app shell + auth + Mongo models.",
    correlationId: randomUUID(),
    actorName: "demo-script",
  });

  const sowGate = await artifacts.sendSowToClient({
    tenantId,
    projectId: project.id,
    artifactId: sow.id,
    correlationId: randomUUID(),
    actorName: "demo-script",
  });

  const listed = await artifacts.listByProject(tenantId, project.id);

  return {
    leadToOnboard: {
      branch: pipelineResult.branch,
      stages: pipelineResult.steps.map((step) => step.stage),
      pendingEmailGates: pipelineResult.pendingEmailGates.length,
    },
    briefToScaffold: {
      kinds: listed.map((artifact) => artifact.kind).sort(),
      sowGateId: sowGate.gateId,
    },
    effectsRun: effects.runCount(),
  };
};

describe("demo paths", () => {
  it("covers lead → onboard and brief → SOW → scaffold", async () => {
    const result = await runDemoPaths();

    expect(result.leadToOnboard.branch).toBe("onboard");
    expect(result.leadToOnboard.stages).toContain("onboard");
    expect(result.briefToScaffold.kinds).toEqual([
      "brief",
      "mvp_scaffold",
      "sow",
    ]);
    expect(result.briefToScaffold.sowGateId.length).toBeGreaterThan(0);
  });

  it("leaves every client-facing action waiting for a human approval", async () => {
    const result = await runDemoPaths();

    expect(result.leadToOnboard.pendingEmailGates).toBeGreaterThan(0);
    expect(result.effectsRun).toBe(0);
  });
});
