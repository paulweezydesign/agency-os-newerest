import { describe, expect, it } from "vitest";
import { createInMemoryAgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import { createInMemoryClientRepository } from "@/lib/clients/client-repository";
import { createClientService } from "@/lib/clients/client-service";
import { createInMemoryResendClient } from "@/lib/email/resend-client.fake";
import { createPolicyGateEffects } from "@/lib/policy-gates/effects";
import { createInMemoryPolicyGateRepository } from "@/lib/policy-gates/policy-gate-repository";
import { createPolicyGateService } from "@/lib/policy-gates/policy-gate-service";
import { createInMemoryArtifactRepository } from "@/lib/project-artifacts/artifact-repository";
import { createInMemoryBudgetAlertRepository } from "@/lib/projects/budget-alert-repository";
import { createInMemoryProjectRepository } from "@/lib/projects/project-repository";
import { createProjectService } from "@/lib/projects/project-service";
import { createInMemoryDepositRequestRepository } from "./deposit-request-repository";
import { createDepositService } from "./deposit-service";
import { createInMemoryStripeClient } from "./stripe-client.fake";

const setup = () => {
  const stripe = createInMemoryStripeClient();
  const clientRepository = createInMemoryClientRepository();
  const clients = createClientService(clientRepository);
  const projectRepository = createInMemoryProjectRepository();
  const projects = createProjectService(
    projectRepository,
    clients,
    createInMemoryBudgetAlertRepository(),
  );
  const depositRequests = createInMemoryDepositRequestRepository();
  const effects = createPolicyGateEffects({
    resend: () => createInMemoryResendClient(),
    stripe: () => stripe,
    artifacts: createInMemoryArtifactRepository(),
    projects: projectRepository,
    clients: clientRepository,
    depositRequests,
    env: { STRIPE_SECRET_KEY: "test-token", AGENCYOS_APP_URL: "https://agencyos.example.test" },
  });
  const policyGates = createPolicyGateService(
    createInMemoryPolicyGateRepository(),
    createInMemoryAgentActionLogRepository(),
    effects.run,
    undefined,
    effects.prepare,
  );
  const deposits = createDepositService({ projects, policyGates });
  return { stripe, clients, projects, policyGates, deposits, depositRequests };
};

describe("deposit service", () => {
  it("queues a policy gate without creating checkout until approve", async () => {
    const { clients, projects, deposits, stripe, policyGates, depositRequests } = setup();
    const client = await clients.create({ tenantId: "t1", name: "Acme" });
    const project = await projects.create({
      tenantId: "t1",
      clientId: client.id,
      name: "P",
      budget: 5000,
      timelineStart: "2026-01-01",
      timelineEnd: "2026-06-01",
    });

    const gate = await deposits.requestDeposit({
      tenantId: "t1",
      projectId: project.id,
      amount: 1000,
      requestedBy: "operator",
      correlationId: "c1",
    });

    expect(gate.status).toBe("pending");
    expect(gate.actionType).toBe("invoice_or_deposit");
    expect(stripe.sessions).toHaveLength(0);

    const approved = await policyGates.approve({
      tenantId: "t1",
      gateId: gate.id,
      decidedBy: "operator",
      correlationId: "c2",
    });

    expect(approved.status).toBe("approved");
    expect(stripe.sessions).toHaveLength(1);
    const session = stripe.sessions[0]!;
    expect(session.amount).toBe(1000);
    expect(approved).toMatchObject({
      effectStatus: "succeeded",
      effectReference: { provider: "stripe", id: session.id, url: session.url },
    });
    expect(await depositRequests.listByProject("t1", project.id)).toEqual([
      expect.objectContaining({
        tenantId: "t1",
        projectId: project.id,
        gateId: gate.id,
        sessionId: session.id,
        url: session.url,
        amount: 1000,
        currency: "usd",
        status: "open",
      }),
    ]);
  });

  it.each([0, -5, 10.001])("refuses a Deposit of %d before a gate exists", async (amount) => {
    const { clients, projects, deposits, policyGates } = setup();
    const client = await clients.create({ tenantId: "t1", name: "Acme" });
    const project = await projects.create({
      tenantId: "t1",
      clientId: client.id,
      name: "P",
      budget: 5000,
      timelineStart: "2026-01-01",
      timelineEnd: "2026-06-01",
    });

    await expect(deposits.requestDeposit({
      tenantId: "t1",
      projectId: project.id,
      amount,
      requestedBy: "operator",
      correlationId: "c1",
    })).rejects.toThrow(/Deposit amount/);
    expect(await policyGates.list("t1")).toEqual([]);
  });

  it("records deposit totals from checkout completion", async () => {
    const { clients, projects, deposits } = setup();
    const client = await clients.create({ tenantId: "t1", name: "Acme" });
    const project = await projects.create({
      tenantId: "t1",
      clientId: client.id,
      name: "P",
      budget: 5000,
      timelineStart: "2026-01-01",
      timelineEnd: "2026-06-01",
    });

    const result = await deposits.applyCheckoutCompleted({
      tenantId: "t1",
      projectId: project.id,
      amount: 1000,
      sessionId: "cs_test_1",
    });

    expect(result.depositTotal).toBe(1000);
    const updated = await projects.get("t1", project.id);
    expect(updated?.depositTotal).toBe(1000);
  });
});
