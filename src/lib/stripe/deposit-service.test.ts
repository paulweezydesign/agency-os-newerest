import { afterEach, describe, expect, it, vi } from "vitest";
import { createInMemoryAgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import type { AuthSession } from "@/lib/auth/session-context";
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
import { depositAmountSchema } from "./deposit-request-schemas";
import {
  applyCheckoutCompleted,
  applyCheckoutFailed,
  applyCheckoutPending,
  createDepositService,
} from "./deposit-service";
import { handleStartDeposit } from "./deposits-api";
import { STRIPE_MAX_AMOUNT_CENTS } from "./stripe-client";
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
    env: { STRIPE_SECRET_KEY: "test-token", AGENCYOS_APP_URL: "https://agencyos.example.test",
      STRIPE_WEBHOOK_SECRET: "whsec_test_placeholder" },
  });
  const actionLogs = createInMemoryAgentActionLogRepository();
  const policyGates = createPolicyGateService(
    createInMemoryPolicyGateRepository(),
    actionLogs,
    effects.run,
    undefined,
    effects.prepare,
  );
  const deposits = createDepositService({ projects, policyGates });
  return {
    stripe,
    clients,
    projects,
    projectRepository,
    actionLogs,
    policyGates,
    deposits,
    depositRequests,
  };
};

describe("deposit service", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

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

  it.each([0, -5, 10.001, 10_000_000_000])("refuses a Deposit of %d before a gate exists", async (amount) => {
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

  it("answers 201 with the stored Deposit gate when the request's log entry cannot be written", async () => {
    const { clients, projects, deposits, policyGates, actionLogs } = setup();
    const client = await clients.create({ tenantId: "t1", name: "Acme" });
    const project = await projects.create({
      tenantId: "t1",
      clientId: client.id,
      name: "P",
      budget: 5000,
      timelineStart: "2026-01-01",
      timelineEnd: "2026-06-01",
    });
    vi.spyOn(actionLogs, "append").mockRejectedValueOnce(
      Object.assign(new Error("connect to db-host:27017 failed"), { name: "MongoNetworkError" }));
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const result = await handleStartDeposit({
      session: { user: { id: "operator", role: "agent-operator", tenantId: "t1" } },
      deposits,
      projectId: project.id,
      body: { amount: 500 },
    });

    // A 201 leaves the operator nothing to retry, so the Project keeps one gate.
    const pending = await policyGates.listPending("t1");
    expect(pending).toEqual([expect.objectContaining({ actionType: "invoice_or_deposit", projectId: project.id })]);
    expect(result).toEqual({ status: 201, body: pending[0] });
    expect(logged.mock.calls.flat().join(" ")).toBe(
      `[policy-gates] gate ${pending[0]!.id} is recorded, but the policyGates.request entry failed: MongoNetworkError`);
  });

  describe("with a request key from the caller", () => {
    const operator = {
      user: { id: "operator", role: "agent-operator", tenantId: "t1" },
    } satisfies AuthSession;

    const keyedWorld = async () => {
      const world = setup();
      const client = await world.clients.create({ tenantId: "t1", name: "Acme" });
      const project = await world.projects.create({
        tenantId: "t1",
        clientId: client.id,
        name: "P",
        budget: 5000,
        timelineStart: "2026-01-01",
        timelineEnd: "2026-06-01",
      });
      const start = (body: unknown) =>
        handleStartDeposit({ session: operator, deposits: world.deposits, projectId: project.id, body });
      return { ...world, start };
    };

    it("answers a retried request with the gate its first try stored, and logs the request once", async () => {
      const { start, policyGates, actionLogs } = await keyedWorld();

      const first = await start({ amount: 500, requestKey: "form-key-0001" });
      const retry = await start({ amount: 500, requestKey: "form-key-0001" });

      expect(first.status).toBe(201);
      expect(retry).toEqual(first);
      expect(await policyGates.listPending("t1")).toEqual([first.body]);
      const { entries } = await actionLogs.listPage({ tenantId: "t1", limit: 10 });
      expect(entries.map((entry) => entry.toolName)).toEqual(["policyGates.request"]);
    });

    it("answers 409 and requests nothing new when the key comes back with another amount", async () => {
      const { start, policyGates } = await keyedWorld();
      await start({ amount: 500, requestKey: "form-key-0001" });

      const changed = await start({ amount: 600, requestKey: "form-key-0001" });

      expect(changed).toEqual({ status: 409, body: { error:
        "An earlier try of this request already asked for a different amount, so nothing new was requested. Check the approval queue, then reload the page to request another Deposit." } });
      expect((await policyGates.listPending("t1")).map((gate) => gate.payload.amount)).toEqual([500]);
    });

    it("stores a gate of its own for another tenant's operator who sends the same key", async () => {
      const { start, clients, projects, deposits, policyGates } = await keyedWorld();
      const first = await start({ amount: 500, requestKey: "form-key-0001" });
      const client = await clients.create({ tenantId: "t2", name: "Globex" });
      const project = await projects.create({ tenantId: "t2", clientId: client.id, name: "Q", budget: 5000,
        timelineStart: "2026-01-01", timelineEnd: "2026-06-01" });

      const other = await handleStartDeposit({ session: { user: { ...operator.user, tenantId: "t2" } },
        deposits, projectId: project.id, body: { amount: 500, requestKey: "form-key-0001" } });

      expect(other).toMatchObject({ status: 201, body: { tenantId: "t2", projectId: project.id } });
      expect(await policyGates.listPending("t2")).toEqual([other.body]);
      expect(await policyGates.listPending("t1")).toEqual([first.body]);
    });

    it.each(["", "  short  ", "k".repeat(101), 12345678])("refuses the request key %j and stores no gate", async (requestKey) => {
      const { start, policyGates } = await keyedWorld();

      expect(await start({ amount: 500, requestKey })).toEqual({ status: 400, body: { error: "Invalid request" } });
      expect(await policyGates.list("t1")).toEqual([]);
    });
  });

  it("accepts the largest Deposit Stripe can charge, and nothing above it", () => {
    expect(depositAmountSchema.safeParse(STRIPE_MAX_AMOUNT_CENTS / 100).success).toBe(true);
    expect(depositAmountSchema.safeParse(9_999_999_999.99).success).toBe(true);
    expect(depositAmountSchema.safeParse(10_000_000_000).error?.issues[0]?.message)
      .toBe("Deposit amount is more than Stripe can charge ($9,999,999,999.99)");
  });

  it("credits the approved Deposit once from its paid Checkout Session", async () => {
    const { clients, projects, deposits, stripe, policyGates, depositRequests, projectRepository } =
      setup();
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
    await policyGates.approve({
      tenantId: "t1",
      gateId: gate.id,
      decidedBy: "operator",
      correlationId: "c2",
    });
    const session = {
      id: stripe.sessions[0]!.id,
      amount_total: 100_000,
      currency: "usd",
      payment_status: "paid" as const,
      metadata: { tenantId: "t1", projectId: project.id, gateId: gate.id },
    };
    const apply = () =>
      applyCheckoutCompleted({ depositRequests, projects: projectRepository }, session);

    const results = [await apply(), await apply()];

    expect(results.map((result) => result.outcome)).toEqual(["credited", "already_credited"]);
    expect(results[0]).toEqual({
      outcome: "credited",
      tenantId: "t1",
      projectId: project.id,
      gateId: gate.id,
      amount: 1000,
      depositTotal: 1000,
    });
    expect((await projects.get("t1", project.id))?.depositTotal).toBe(1000);
    expect((await depositRequests.getBySessionId(session.id))?.status).toBe("paid");
  });

  it("credits nothing for an unpaid session, an unknown session or another amount", async () => {
    const { depositRequests, projectRepository } = setup();
    const getBySessionId = vi.spyOn(depositRequests, "getBySessionId");
    const session = {
      id: "cs_test_unknown",
      amount_total: 100_000,
      currency: "usd",
      payment_status: "unpaid" as const,
      metadata: { tenantId: "t1", projectId: "p1" },
    };
    const deps = { depositRequests, projects: projectRepository };

    expect(await applyCheckoutCompleted(deps, session)).toEqual({ outcome: "awaiting_payment" });
    expect(getBySessionId).not.toHaveBeenCalled();
    expect(
      await applyCheckoutCompleted(deps, { ...session, payment_status: "paid" }),
    ).toEqual({ outcome: "unknown_session" });

    await depositRequests.create({
      tenantId: "t1",
      projectId: "p1",
      gateId: "g1",
      sessionId: session.id,
      url: "https://checkout.stripe.com/c/pay/cs_test_unknown",
      amount: 1000,
      currency: "usd",
    });
    expect(
      await applyCheckoutCompleted(deps, { ...session, payment_status: "paid", amount_total: 1000 }),
    ).toEqual({ outcome: "mismatch", tenantId: "t1", projectId: "p1", gateId: "g1" });
    expect((await depositRequests.getBySessionId(session.id))?.status).toBe("open");
  });

  it("names the stored request's Tenant, Project and gate when the session names others", async () => {
    const { depositRequests, projectRepository } = setup();
    await depositRequests.create({ tenantId: "t1", projectId: "p1", gateId: "g1",
      sessionId: "cs_test_other_scope", url: "https://checkout.stripe.com/c/pay/cs_test_other_scope",
      amount: 1000, currency: "usd" });
    const session = {
      id: "cs_test_other_scope",
      amount_total: 100_000,
      currency: "usd",
      payment_status: "paid" as const,
      metadata: { tenantId: "t2", projectId: "p2", gateId: "g2" },
    };
    const deps = { depositRequests, projects: projectRepository };
    const mismatch = { outcome: "mismatch", tenantId: "t1", projectId: "p1", gateId: "g1" };

    expect(await applyCheckoutCompleted(deps, session)).toEqual(mismatch);
    expect(await applyCheckoutPending(deps, { ...session, payment_status: "unpaid" })).toEqual(mismatch);
    expect(await applyCheckoutFailed(deps, { ...session, payment_status: "unpaid" })).toEqual(mismatch);
    expect((await depositRequests.getBySessionId(session.id))?.status).toBe("open");
  });

  it("marks a delayed payment processing, then failed, and credits nothing", async () => {
    const { depositRequests } = setup();
    const request = await depositRequests.create({ tenantId: "t1", projectId: "p1", gateId: "g1",
      sessionId: "cs_test_delayed", url: "https://checkout.stripe.com/c/pay/cs_test_delayed",
      amount: 1000, currency: "usd" });
    const session = {
      id: request.sessionId,
      amount_total: 100_000,
      currency: "usd",
      payment_status: "unpaid" as const,
      metadata: { tenantId: "t1", projectId: "p1", gateId: "g1" },
    };
    const deps = { depositRequests };
    const scope = { tenantId: "t1", projectId: "p1", gateId: "g1" };

    expect(await applyCheckoutPending(deps, session)).toEqual({ outcome: "payment_processing", ...scope });
    expect(await applyCheckoutPending(deps, session)).toEqual({ outcome: "payment_processing", ...scope });
    expect(await applyCheckoutFailed(deps, session)).toEqual({ outcome: "payment_failed", ...scope });
    expect(await applyCheckoutFailed(deps, session)).toEqual({ outcome: "payment_failed", ...scope });
    expect(await applyCheckoutPending(deps, session)).toEqual({ outcome: "already_settled", ...scope });
    expect((await depositRequests.getBySessionId(session.id))?.status).toBe("failed");
    expect(await applyCheckoutFailed(deps, { ...session, id: "cs_test_other" }))
      .toEqual({ outcome: "unknown_session" });
    expect(await applyCheckoutPending(deps, { ...session, amount_total: 1 })).toEqual({ outcome: "mismatch", ...scope });
  });

  it("marks a failed Deposit request paid when Stripe then confirms the payment, and credits it once", async () => {
    const { depositRequests, projects, clients, projectRepository } = setup();
    const client = await clients.create({ tenantId: "t1", name: "Acme" });
    const project = await projects.create({
      tenantId: "t1",
      clientId: client.id,
      name: "P",
      budget: 5000,
      timelineStart: "2026-01-01",
      timelineEnd: "2026-06-01",
    });
    const request = await depositRequests.create({ tenantId: "t1", projectId: project.id, gateId: "g1",
      sessionId: "cs_test_failed_then_paid", url: "https://checkout.stripe.com/c/pay/cs_test_failed_then_paid",
      amount: 1000, currency: "usd" });
    const session = {
      id: request.sessionId,
      amount_total: 100_000,
      currency: "usd",
      payment_status: "unpaid" as const,
      metadata: { tenantId: "t1", projectId: project.id, gateId: "g1" },
    };
    const deps = { depositRequests, projects: projectRepository };
    expect((await applyCheckoutFailed(deps, session)).outcome).toBe("payment_failed");

    const paid = { ...session, payment_status: "paid" as const };
    const results = [await applyCheckoutCompleted(deps, paid), await applyCheckoutCompleted(deps, paid)];

    expect(results.map((result) => result.outcome)).toEqual(["credited", "already_credited"]);
    expect((await depositRequests.getBySessionId(session.id))?.status).toBe("paid");
    expect((await projects.get("t1", project.id))?.depositTotal).toBe(1000);
    // A late failure cannot take the paid request back.
    expect((await applyCheckoutFailed(deps, session)).outcome).toBe("already_settled");
    expect((await depositRequests.getBySessionId(session.id))?.status).toBe("paid");
  });
});
