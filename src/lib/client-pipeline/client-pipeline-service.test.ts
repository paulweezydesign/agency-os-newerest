import { describe, expect, it } from "vitest";
import { createInMemoryAgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import { createInMemoryClientRepository } from "@/lib/clients/client-repository";
import { createClientService } from "@/lib/clients/client-service";
import { createInMemoryResendClient } from "@/lib/email/resend-client.fake";
import { createPolicyGateEffects } from "@/lib/policy-gates/effects";
import { createInMemoryPolicyGateRepository } from "@/lib/policy-gates/policy-gate-repository";
import { createPolicyGateService } from "@/lib/policy-gates/policy-gate-service";
import { createInMemoryArtifactRepository } from "@/lib/project-artifacts/artifact-repository";
import { createInMemoryProjectRepository } from "@/lib/projects/project-repository";
import { createInMemoryDepositRequestRepository } from "@/lib/stripe/deposit-request-repository";
import { createInMemoryStripeClient } from "@/lib/stripe/stripe-client.fake";
import {
  createClientPipelineService,
  HIGH_LEAD_SCORE,
  MID_LEAD_SCORE,
} from "./client-pipeline-service";

const setup = () => {
  const clientRepository = createInMemoryClientRepository();
  const clients = createClientService(clientRepository);
  const resend = createInMemoryResendClient();
  const effects = createPolicyGateEffects({
    resend: () => resend,
    stripe: () => createInMemoryStripeClient(),
    artifacts: createInMemoryArtifactRepository(),
    projects: createInMemoryProjectRepository(),
    clients: clientRepository,
    depositRequests: createInMemoryDepositRequestRepository(),
  });
  const policyGates = createPolicyGateService(
    createInMemoryPolicyGateRepository(),
    createInMemoryAgentActionLogRepository(),
    effects.run,
    undefined,
    undefined,
    // Production's check when a gate is requested: an email Resend would refuse is not queued.
    effects.resolveRequest,
  );
  const pipeline = createClientPipelineService({ clients, policyGates });
  return { clientRepository, clients, resend, policyGates, pipeline };
};

describe("createClientPipelineService", () => {
  it("branches high scores to onboard and queues gated email without sending", async () => {
    const { clients, resend, policyGates, pipeline } = setup();
    const client = await clients.create({
      tenantId: "t1",
      name: "Acme",
      contactEmail: "lead@acme.test",
    });

    const result = await pipeline.run({
      tenantId: "t1",
      clientId: client.id,
      leadScore: HIGH_LEAD_SCORE,
      requestedBy: "prospector",
      correlationId: "corr-1",
    });

    expect(result.branch).toBe("onboard");
    expect(result.client.pipelineStage).toBe("onboard");
    expect(result.pendingEmailGates).toHaveLength(1);
    expect(result.pendingEmailGates[0]?.status).toBe("pending");
    expect(resend.sendCount()).toBe(0);

    await policyGates.approve({
      tenantId: "t1",
      gateId: result.pendingEmailGates[0]!.id,
      decidedBy: "operator",
      correlationId: "corr-approve",
    });

    expect(resend.sendCount()).toBe(1);
    expect(resend.sent[0]).toMatchObject({
      to: "lead@acme.test",
      idempotencyKey: `policy-gate/${result.pendingEmailGates[0]!.id}`,
    });
  });

  it("branches mid scores to nurture with gated email", async () => {
    const { clients, resend, pipeline } = setup();
    const client = await clients.create({
      tenantId: "t1",
      name: "Beta",
      contactEmail: "hello@beta.test",
    });

    const result = await pipeline.run({
      tenantId: "t1",
      clientId: client.id,
      leadScore: MID_LEAD_SCORE,
      requestedBy: "nurture",
      correlationId: "corr-2",
    });

    expect(result.branch).toBe("nurture");
    expect(result.client.pipelineStage).toBe("nurture");
    expect(result.steps.map((step) => step.agentRole)).toContain("nurture");
    expect(result.pendingEmailGates).toHaveLength(1);
    expect(resend.sendCount()).toBe(0);
  });

  it("disqualifies low scores without email", async () => {
    const { clients, resend, pipeline } = setup();
    const client = await clients.create({
      tenantId: "t1",
      name: "Low",
      contactEmail: "low@example.com",
    });

    const result = await pipeline.run({
      tenantId: "t1",
      clientId: client.id,
      leadScore: MID_LEAD_SCORE - 1,
      requestedBy: "prospector",
      correlationId: "corr-3",
    });

    expect(result.branch).toBe("prospect");
    expect(result.client.pipelineStage).toBe("disqualified");
    expect(result.pendingEmailGates).toHaveLength(0);
    expect(resend.sendCount()).toBe(0);
  });
});

describe("createClientPipelineService and Resend's 320-character recipient limit", () => {
  const tooLong = `${"a".repeat(309)}@client.test`;
  const refusedAddress = {
    name: "ZodError",
    issues: [expect.objectContaining({
      path: ["contactEmail"],
      message: "Enter one email address, such as name@example.com.",
    })],
  };

  it.each([MID_LEAD_SCORE, HIGH_LEAD_SCORE])(
    "refuses a run at score %i for a Client saved with a longer address, before moving it",
    async (leadScore) => {
      const { clientRepository, clients, policyGates, pipeline } = setup();
      // Stored without the Client schemas' check, like a Client saved before the limit.
      const client = await clientRepository.create({
        tenantId: "t1",
        name: "Long",
        contactEmail: tooLong,
      });

      await expect(pipeline.run({
        tenantId: "t1",
        clientId: client.id,
        leadScore,
        requestedBy: "prospector",
        correlationId: "corr-long",
      })).rejects.toMatchObject(refusedAddress);

      expect(await clients.get("t1", client.id)).toMatchObject({
        pipelineStage: "lead",
        leadScore: 0,
      });
      expect(await policyGates.listPending("t1")).toEqual([]);
    },
  );

  it("refuses a longer address supplied with a run, and keeps the Client's own", async () => {
    const { clients, policyGates, pipeline } = setup();
    const client = await clients.create({
      tenantId: "t1",
      name: "Acme",
      contactEmail: "lead@acme.test",
    });

    await expect(pipeline.run({
      tenantId: "t1",
      clientId: client.id,
      leadScore: HIGH_LEAD_SCORE,
      contactEmail: tooLong,
      requestedBy: "prospector",
      correlationId: "corr-long",
    })).rejects.toMatchObject(refusedAddress);

    expect(await clients.get("t1", client.id)).toMatchObject({
      pipelineStage: "lead",
      contactEmail: "lead@acme.test",
    });
    expect(await policyGates.listPending("t1")).toEqual([]);
  });

  it("queues the email to an address of exactly 320 characters", async () => {
    const { clients, pipeline } = setup();
    const contactEmail = `${"a".repeat(308)}@client.test`;
    const client = await clients.create({ tenantId: "t1", name: "Acme", contactEmail });

    const result = await pipeline.run({
      tenantId: "t1",
      clientId: client.id,
      leadScore: HIGH_LEAD_SCORE,
      requestedBy: "prospector",
      correlationId: "corr-320",
    });

    expect(result.client.pipelineStage).toBe("onboard");
    expect(result.pendingEmailGates.map((gate) => gate.payload.to)).toEqual([contactEmail]);
  });
});
