import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createInMemoryAgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import { createInMemoryClientRepository } from "@/lib/clients/client-repository";
import { createScriptedFetch } from "@/lib/integrations/testing/scripted-fetch";
import { createInMemoryArtifactRepository } from "@/lib/project-artifacts/artifact-repository";
import { createInMemoryProjectRepository } from "@/lib/projects/project-repository";
import { getDepositRequestModel } from "@/lib/stripe/deposit-request-model";
import { createMongooseDepositRequestRepository } from "@/lib/stripe/deposit-request-mongoose-repository";
import { createStripeHttpClient } from "@/lib/stripe/stripe-http-client";
import { createPolicyGateEffects } from "./effects";
import { createMongoosePolicyGateRepository } from "./mongoose-policy-gate-repository";
import { getPolicyGateModel } from "./policy-gate-model";
import { createPolicyGateService } from "./policy-gate-service";

const uri = process.env.MONGODB_TEST_URI;
// Explicit opt-in; never connect to a production or remote database from this suite.
const enabled =
  !!uri &&
  /^mongodb:\/\/(127\.0\.0\.1|localhost):\d+\/[^?]*test[^?]*(\?|$)/.test(uri);
const tenantId = `policy-gate-effects-test-${randomUUID()}`;

const STRIPE_ENV = { STRIPE_SECRET_KEY: "test-token", AGENCYOS_APP_URL: "https://agencyos.example.test" };
const ENV = { ...STRIPE_ENV, STRIPE_WEBHOOK_SECRET: "whsec_test_placeholder" };

// Trimmed from the "Response" examples of Create and Expire a Checkout Session:
// https://docs.stripe.com/api/checkout/sessions/create and https://docs.stripe.com/api/checkout/sessions/expire
const checkoutSession = (id: string, status: "open" | "expired") => ({
  status: 200,
  json: { id, object: "checkout.session", amount_total: 9900, currency: "usd", payment_status: "unpaid", status,
    url: status === "open" ? `https://checkout.stripe.com/c/pay/${id}` : null },
});

describe.skipIf(!enabled)("Deposit approval when the Deposit request cannot be stored, on MongoDB (opt-in)", () => {
  beforeAll(async () => {
    await mongoose.connect(uri!);
    await Promise.all([getDepositRequestModel().init(), getPolicyGateModel().init()]);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });
  afterAll(async () => {
    await Promise.all([
      getDepositRequestModel().deleteMany({ tenantId }),
      getPolicyGateModel().deleteMany({ tenantId }),
    ]);
    await mongoose.disconnect();
  });

  /** Approves one Deposit gate whose Deposit request insert reports a failure, after storing it when `stored`. */
  const approveUnrecorded = async ({ stored }: { stored: boolean }) => {
    const sessionId = `cs_test_${randomUUID().replaceAll("-", "")}`;
    const scripted = createScriptedFetch([checkoutSession(sessionId, "open"), checkoutSession(sessionId, "expired")]);
    const depositRequests = createMongooseDepositRequestRepository();
    const store = depositRequests.create;
    vi.spyOn(depositRequests, "create").mockImplementationOnce(async (input) => {
      if (stored) await store(input);
      throw new Error("Connection reset");
    });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const clients = createInMemoryClientRepository();
    const projects = createInMemoryProjectRepository();
    const client = await clients.create({ tenantId, name: "Client Co" });
    const project = await projects.create({ tenantId, clientId: client.id, name: "Website",
      budget: 5000, timelineStart: "2026-01-01", timelineEnd: "2026-06-01" });
    const effects = createPolicyGateEffects({
      resend: () => {
        throw new Error("A Deposit approval never sends email");
      },
      stripe: () => createStripeHttpClient(STRIPE_ENV, { fetch: scripted.fetch, sleep: async () => {} }),
      artifacts: createInMemoryArtifactRepository(),
      projects,
      clients,
      depositRequests,
      env: ENV,
    });
    const gates = createMongoosePolicyGateRepository();
    const service = createPolicyGateService(gates, createInMemoryAgentActionLogRepository(), effects.run,
      undefined, effects.prepare, effects.resolveRequest);
    const requested = await service.request({ tenantId, actionType: "invoice_or_deposit",
      payload: { kind: "deposit", amount: 99, projectId: project.id, currency: "usd" }, projectId: project.id,
      requestedBy: "operator-1", correlationId: randomUUID() });

    await expect(service.approve({ tenantId, gateId: requested.id, decidedBy: "operator-1",
      correlationId: randomUUID() })).rejects.toThrow("Effect outcome requires manual reconciliation");

    return {
      sessionId,
      sent: scripted.requests.map((request) => `${request.method} ${request.url}`),
      gate: await gates.getByTenantAndId(tenantId, requested.id),
      document: await getPolicyGateModel().findById(requested.id).lean().exec(),
      requests: await depositRequests.listByProject(tenantId, project.id),
    };
  };

  it("expires the session when MongoDB holds no Deposit request for it, and keeps how it ended on the gate", async () => {
    const { sessionId, sent, gate, document, requests } = await approveUnrecorded({ stored: false });
    const reference = { provider: "stripe", id: sessionId, url: `https://checkout.stripe.com/c/pay/${sessionId}`,
      sessionStatus: "expired" };

    expect(sent).toEqual([
      "POST https://api.stripe.com/v1/checkout/sessions",
      `POST https://api.stripe.com/v1/checkout/sessions/${sessionId}/expire`,
    ]);
    expect(gate).toMatchObject({ effectStatus: "unknown", effectReference: reference });
    expect(document?.effectReference).toEqual(reference);
    expect(requests).toEqual([]);
  });

  it("never expires the session when MongoDB stored its Deposit request although the insert reported a failure", async () => {
    const { sessionId, sent, gate, document, requests } = await approveUnrecorded({ stored: true });
    const reference = { provider: "stripe", id: sessionId, url: `https://checkout.stripe.com/c/pay/${sessionId}` };

    expect(sent).toEqual(["POST https://api.stripe.com/v1/checkout/sessions"]);
    expect(gate).toMatchObject({ effectStatus: "unknown", effectReference: reference });
    expect(document?.effectReference).toEqual(reference);
    expect(requests).toEqual([expect.objectContaining({ sessionId, status: "open" })]);
  });
});
