import { vi } from "vitest";
import { createInMemoryAgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import type { AuthSession } from "@/lib/auth/session-context";
import { createInMemoryClientRepository } from "@/lib/clients/client-repository";
import { createResendHttpClient } from "@/lib/email/resend-http-client";
import type { IntegrationFetch } from "@/lib/integrations/http";
import {
  createScriptedFetch,
  type ScriptedStep,
} from "@/lib/integrations/testing/scripted-fetch";
import { createInMemoryArtifactRepository } from "@/lib/project-artifacts/artifact-repository";
import { createPolicyGateEffects } from "@/lib/policy-gates/effects";
import { createInMemoryPolicyGateRepository } from "@/lib/policy-gates/policy-gate-repository";
import { createPolicyGateService } from "@/lib/policy-gates/policy-gate-service";
import { handleDecidePolicyGate } from "@/lib/policy-gates/policy-gates-api";
import type { PolicyGate, PolicyGateActionType } from "@/lib/policy-gates/schemas";
import { createInMemoryProjectRepository } from "@/lib/projects/project-repository";
import { createInMemoryDepositRequestRepository } from "@/lib/stripe/deposit-request-repository";
import { createStripeHttpClient } from "@/lib/stripe/stripe-http-client";

/**
 * Test-only. The real policy gate service and effects over in-memory
 * repositories, with the Resend and Stripe adapters on a scripted fetch, so
 * every gate a test shows is one the service actually produced.
 */

export const TENANT = "tenant-default";

export const RESEND_ENV = {
  RESEND_API_KEY: "test-token",
  AGENCYOS_EMAIL_FROM: "studio@example.test",
};
export const STRIPE_ENV = {
  STRIPE_SECRET_KEY: "test-token",
  AGENCYOS_APP_URL: "https://agencyos.example.test",
};
export const STRIPE_WEBHOOK_ENV = { STRIPE_WEBHOOK_SECRET: "whsec_test_placeholder" };

export const operator = {
  user: { id: "user-operator", role: "agent-operator", tenantId: TENANT },
} satisfies AuthSession;

// The "Response" example of Send Email: https://resend.com/docs/api-reference/emails/send-email
export const RESEND_SENT = { status: 200, json: { id: "49a3999c-0ce1-4ea6-ab68-afcd6dc2e794" } };

// Resend's error body: https://resend.com/docs/api-reference/errors
export const RESEND_REFUSED = {
  status: 422,
  json: { statusCode: 422, name: "validation_error", message: "The domain example.test is not verified." },
};

export const SESSION_ID = "cs_test_a11YYufWQzNY63zpQ6QSNRQhkUpVph4WRmzW0zWJO2znZKdVujZ0N0S22u";
export const SESSION_URL = `https://checkout.stripe.com/c/pay/${SESSION_ID}`;

// Trimmed from the "Response" example of Create a Checkout Session:
// https://docs.stripe.com/api/checkout/sessions/create
export const checkoutSession = (amountTotal: number) => ({
  status: 200,
  json: {
    id: SESSION_ID,
    object: "checkout.session",
    amount_total: amountTotal,
    currency: "usd",
    mode: "payment",
    payment_status: "unpaid",
    status: "open",
    url: SESSION_URL,
  },
});

export const lostResponse = () => new TypeError("socket hang up");

export const email = { to: "lead@client.test", subject: "Kickoff", body: "Hello from the studio." };

export const createGateWorld = () => {
  const env: Record<string, string | undefined> = { ...RESEND_ENV, ...STRIPE_ENV, ...STRIPE_WEBHOOK_ENV };
  let scripted = createScriptedFetch([]);
  const fetch: IntegrationFetch = (input, init) => scripted.fetch(input, init);
  const http = { fetch, sleep: async () => {} };
  const gates = createInMemoryPolicyGateRepository();
  const clients = createInMemoryClientRepository();
  const projects = createInMemoryProjectRepository();
  const depositRequests = createInMemoryDepositRequestRepository();
  const artifacts = createInMemoryArtifactRepository();
  const effects = createPolicyGateEffects({
    resend: () => createResendHttpClient(RESEND_ENV, http),
    stripe: () => createStripeHttpClient(STRIPE_ENV, http),
    artifacts,
    projects,
    clients,
    depositRequests,
    env,
  });
  const service = createPolicyGateService(
    gates,
    createInMemoryAgentActionLogRepository(),
    effects.run,
    undefined,
    effects.prepare,
    effects.resolveRequest,
  );

  const request = (
    actionType: PolicyGateActionType,
    payload: Record<string, unknown>,
    options: { projectId?: string; dryRun?: boolean } = {},
  ) =>
    service.request({ tenantId: TENANT, actionType, payload, ...options,
      requestedBy: "agent-operator:user-operator", correlationId: `corr-${actionType}` });

  /** Provider calls from now on are answered from `steps` only. */
  const script = (steps: ScriptedStep[]) => {
    scripted = createScriptedFetch(steps);
    return scripted;
  };

  /** Decides through the API handler, answering provider calls from `steps` only. */
  const decide = async (
    gateId: string,
    decision: "approve" | "deny" | "recover",
    steps: ScriptedStep[] = [],
  ) => {
    script(steps);
    const result = await handleDecidePolicyGate({ session: operator, service, gateId, body: { decision } });
    return { result, requests: scripted.requests.length, remaining: scripted.remaining() };
  };

  const createProject = async () => {
    const client = await clients.create({ tenantId: TENANT, name: "Client Co", contactEmail: "owner@client.test" });
    return projects.create({ tenantId: TENANT, clientId: client.id, name: "Website",
      budget: 5000, timelineStart: "2026-01-01", timelineEnd: "2026-06-01" });
  };

  const stored = async (gate: PolicyGate) => {
    const current = await gates.getByTenantAndId(TENANT, gate.id);
    if (!current) throw new Error(`Gate ${gate.id} is gone`);
    return current;
  };

  /** A SOW on the Project, whose Client's contact email is owner@client.test. */
  const createSow = (projectId: string, body = "Scope, timeline and price.") =>
    artifacts.create({ tenantId: TENANT, projectId, kind: "sow", title: "Website rebuild", body });

  return { env, gates, service, depositRequests, request, script, decide, createProject, createSow, stored };
};

export type GateWorld = ReturnType<typeof createGateWorld>;

const depositPayload = (projectId: string) => ({ kind: "deposit", amount: 1250.5, projectId, currency: "usd" });

/** One gate in every state the service can leave it in, each produced by the service. */
export const produceEveryOutcome = async (world: GateWorld) => {
  const project = await world.createProject();

  const pendingEmail = await world.request("client_email", email);
  const pendingDeposit = await world.request("invoice_or_deposit", depositPayload(project.id),
    { projectId: project.id });
  const pendingDryRun = await world.request("client_email", { to: "lead@example.test" }, { dryRun: true });
  const sow = await world.createSow(project.id);
  const pendingSow = await world.request("sow_send", { artifactId: sow.id, projectId: project.id },
    { projectId: project.id });
  // Stored before AgencyOS resolved and marked the recipient and content: an
  // older request could carry its own, which approval must not send.
  const pendingLegacySow = await world.gates.create({ tenantId: TENANT, actionType: "sow_send",
    payload: { artifactId: sow.id, projectId: project.id, title: sow.title,
      to: "someone@else.test", subject: "Not the SOW", body: "Other text" }, projectId: project.id,
    requestedBy: "agent-operator:user-operator", correlationId: "corr-legacy-sow" });

  const denied = await world.request("client_email", email);
  await world.decide(denied.id, "deny");

  const sent = await world.request("client_email", email);
  await world.decide(sent.id, "approve", [RESEND_SENT]);

  const checkout = await world.request("invoice_or_deposit", depositPayload(project.id),
    { projectId: project.id });
  await world.decide(checkout.id, "approve", [checkoutSession(125050)]);

  const failed = await world.request("client_email", email);
  await world.decide(failed.id, "approve", [RESEND_REFUSED]);

  const unknown = await world.request("client_email", email);
  await world.decide(unknown.id, "approve", [lostResponse(), lostResponse(), lostResponse()]);

  // Stripe created the session but the Deposit request could not be stored,
  // and Stripe gives no answer to the expire either, so the outcome stays not
  // known and the gate keeps the expire-by-hand text.
  const unrecorded = await world.request("invoice_or_deposit",
    { ...depositPayload(project.id), amount: 99 }, { projectId: project.id });
  vi.spyOn(world.depositRequests, "create").mockRejectedValueOnce(new Error("Database unavailable"));
  await world.decide(unrecorded.id, "approve",
    [{ ...checkoutSession(9900) }, lostResponse(), lostResponse(), lostResponse()]);

  // A crash between the provider call and every write after it.
  const interrupted = await world.request("client_email", email);
  vi.spyOn(world.gates, "completeEffect").mockRejectedValueOnce(new Error("Process stopped"));
  vi.spyOn(world.gates, "failEffect").mockRejectedValueOnce(new Error("Process stopped"));
  await world.decide(interrupted.id, "approve", [RESEND_SENT]).catch(() => undefined);

  const dryRun = await world.request("client_email", { to: "other@example.test" }, { dryRun: true });
  await world.decide(dryRun.id, "approve");

  const dryRunUnrecorded = await world.request("client_email", { to: "third@example.test" }, { dryRun: true });
  vi.spyOn(world.gates, "completeDryRun").mockRejectedValueOnce(new Error("Database unavailable"));
  await world.decide(dryRunUnrecorded.id, "approve");

  const gates = {
    pendingEmail, pendingDeposit, pendingDryRun, pendingSow, pendingLegacySow, denied, sent, checkout,
    failed, unknown, unrecorded, interrupted, dryRun, dryRunUnrecorded,
  };
  const current = await Promise.all(
    Object.entries(gates).map(async ([name, gate]) => [name, await world.stored(gate)] as const),
  );
  return { project, ...(Object.fromEntries(current) as Record<keyof typeof gates, PolicyGate>) };
};
