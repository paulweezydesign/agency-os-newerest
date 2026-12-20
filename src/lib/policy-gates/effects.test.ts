import { describe, expect, it, vi } from "vitest";
import { createInMemoryAgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import type { AuthSession } from "@/lib/auth/session-context";
import { createInMemoryClientRepository } from "@/lib/clients/client-repository";
import { createResendHttpClient } from "@/lib/email/resend-http-client";
import type { EnvSource } from "@/lib/integrations/registry";
import {
  createScriptedFetch,
  type ScriptedStep,
} from "@/lib/integrations/testing/scripted-fetch";
import { createInMemoryArtifactRepository } from "@/lib/project-artifacts/artifact-repository";
import { createInMemoryProjectRepository } from "@/lib/projects/project-repository";
import { createInMemoryDepositRequestRepository } from "@/lib/stripe/deposit-request-repository";
import { createStripeHttpClient } from "@/lib/stripe/stripe-http-client";
import { createPolicyGateEffects, policyGateExpireIdempotencyKey, policyGateIdempotencyKey } from "./effects";
import { createInMemoryPolicyGateRepository } from "./policy-gate-repository";
import { createPolicyGateService, InvalidPolicyGateRequestError } from "./policy-gate-service";
import { handleDecidePolicyGate, handleRequestPolicyGate } from "./policy-gates-api";
import { hasSowSnapshot, type PolicyGateActionType } from "./schemas";

const TENANT = "tenant-a";
const RESEND_ENV = {
  RESEND_API_KEY: "test-token",
  AGENCYOS_EMAIL_FROM: "studio@example.test",
};
const STRIPE_ENV = {
  STRIPE_SECRET_KEY: "test-token",
  AGENCYOS_APP_URL: "https://agencyos.example.test",
};
const WEBHOOK_ENV = { STRIPE_WEBHOOK_SECRET: "whsec_test_placeholder" };
const CONNECTED: EnvSource = { ...RESEND_ENV, ...STRIPE_ENV, ...WEBHOOK_ENV };

const operator: AuthSession = {
  user: { id: "operator-1", role: "agent-operator", tenantId: TENANT },
};

// The "Response" example of Send Email: https://resend.com/docs/api-reference/emails/send-email
const RESEND_SENT = { status: 200, json: { id: "49a3999c-0ce1-4ea6-ab68-afcd6dc2e794" } };

// Resend's error body: https://resend.com/docs/api-reference/errors
const resendError = (statusCode: number, name: string, message: string) => ({
  status: statusCode,
  json: { statusCode, name, message },
});

const SESSION_ID = "cs_test_a11YYufWQzNY63zpQ6QSNRQhkUpVph4WRmzW0zWJO2znZKdVujZ0N0S22u";
const SESSION_URL = `https://checkout.stripe.com/c/pay/${SESSION_ID}`;

// Trimmed from the "Response" example of Create a Checkout Session:
// https://docs.stripe.com/api/checkout/sessions/create
const EXPIRES_AT = 1679686615;

const checkoutSession = (amountTotal: number) => ({
  status: 200,
  json: {
    id: SESSION_ID,
    object: "checkout.session",
    amount_total: amountTotal,
    currency: "usd",
    expires_at: EXPIRES_AT,
    mode: "payment",
    payment_status: "unpaid",
    status: "open",
    url: SESSION_URL,
  },
});

const setup = ({ steps = [], env = CONNECTED }: { steps?: ScriptedStep[]; env?: EnvSource } = {}) => {
  const scripted = createScriptedFetch(steps);
  const http = { fetch: scripted.fetch, sleep: async () => {} };
  const resend = vi.fn(() => createResendHttpClient(RESEND_ENV, http));
  const stripe = vi.fn(() => createStripeHttpClient(STRIPE_ENV, http));
  const gates = createInMemoryPolicyGateRepository();
  const actionLogs = createInMemoryAgentActionLogRepository();
  const clients = createInMemoryClientRepository();
  const projects = createInMemoryProjectRepository();
  const artifacts = createInMemoryArtifactRepository();
  const depositRequests = createInMemoryDepositRequestRepository();
  const effects = createPolicyGateEffects({
    resend, stripe, artifacts, projects, clients, depositRequests, env,
  });
  const service = createPolicyGateService(gates, actionLogs, effects.run, undefined, effects.prepare,
    effects.resolveRequest);

  const request = (actionType: PolicyGateActionType, payload: Record<string, unknown>, projectId?: string) =>
    service.request({ tenantId: TENANT, actionType, payload, projectId,
      requestedBy: "operator", correlationId: `corr-${actionType}` });
  // Stored without the request's check, like a gate queued before requests
  // were checked, which approval must still refuse.
  const store = (actionType: PolicyGateActionType, payload: Record<string, unknown>, projectId?: string) =>
    gates.create({ tenantId: TENANT, actionType, payload, projectId,
      requestedBy: "operator", correlationId: `corr-${actionType}` });
  const approve = (gateId: string) =>
    handleDecidePolicyGate({ session: operator, service, gateId, body: { decision: "approve" } });
  const decisionLogs = async (correlationId: string) =>
    (await actionLogs.listByCorrelationId(TENANT, correlationId))
      .filter((log) => log.toolName !== "policyGates.request");

  const createProject = async (contactEmail?: string) => {
    const client = await clients.create({ tenantId: TENANT, name: "Client Co", contactEmail });
    return projects.create({ tenantId: TENANT, clientId: client.id, name: "Website",
      budget: 5000, timelineStart: "2026-01-01", timelineEnd: "2026-06-01" });
  };

  return { scripted, resend, stripe, gates, actionLogs, clients, projects, artifacts, depositRequests, effects,
    service, request, store, approve, decisionLogs, createProject };
};

// A driver error whose message names the database host.
const databaseError = () =>
  Object.assign(new Error("connect to db-host:27017 failed"), { name: "MongoNetworkError" });

// Stores every log entry but the error entries.
const refuseErrorEntries = ({ actionLogs }: ReturnType<typeof setup>) => {
  const append = actionLogs.append.bind(actionLogs);
  vi.spyOn(actionLogs, "append").mockImplementation((entry) =>
    entry.status === "error" ? Promise.reject(databaseError()) : append(entry));
};

const email = { to: "lead@client.test", subject: "Kickoff", body: "Hello from the studio." };

describe("client_email effect", () => {
  it("sends once through Resend with the gate's idempotency key and stores the email id", async () => {
    const { scripted, gates, request, approve, decisionLogs } = setup({ steps: [RESEND_SENT] });
    const gate = await request("client_email", email);

    const result = await approve(gate.id);

    expect(result).toMatchObject({ status: 200, body: { status: "approved", effectRan: true,
      effectStatus: "succeeded", effectReference: { provider: "resend", id: RESEND_SENT.json.id } } });
    expect(scripted.requests).toHaveLength(1);
    expect(scripted.requests[0]).toMatchObject({
      method: "POST",
      url: "https://api.resend.com/emails",
      headers: { "idempotency-key": `policy-gate/${gate.id}` },
      json: { to: ["lead@client.test"], subject: "Kickoff", text: "Hello from the studio." },
    });
    expect(await gates.getByTenantAndId(TENANT, gate.id)).toMatchObject({
      effectReference: { provider: "resend", id: RESEND_SENT.json.id } });
    expect(await decisionLogs(gate.correlationId)).toEqual([
      expect.objectContaining({ toolName: "policyGates.approve", status: "success" }),
    ]);
  });

  it.each([
    { name: "a sender that is not an address", env: { ...CONNECTED, AGENCYOS_EMAIL_FROM: "studio" }, variable: "AGENCYOS_EMAIL_FROM" },
    { name: "a reply-to listing two addresses", env: { ...CONNECTED, AGENCYOS_EMAIL_REPLY_TO: "a@example.test, b@example.test" }, variable: "AGENCYOS_EMAIL_REPLY_TO" },
  ])("refuses with 409 before the claim when Resend has $name", async ({ env, variable }) => {
    const { scripted, resend, gates, request, approve, decisionLogs } = setup({ env });
    const gate = await request("client_email", email);

    const result = await approve(gate.id);

    expect(result.status).toBe(409);
    expect("error" in result.body && result.body.error).toBe(
      `Approval not recorded. ${variable} is set but cannot be used. Set it to ${
        variable === "AGENCYOS_EMAIL_FROM"
          ? "one sender address, such as name@example.com or Name <name@example.com>"
          : "one reply-to address, such as name@example.com"
      }.`,
    );
    expect(await gates.getByTenantAndId(TENANT, gate.id)).toMatchObject({ status: "pending", effectStatus: "idle" });
    expect(await decisionLogs(gate.correlationId)).toEqual([]);
    expect(resend).not.toHaveBeenCalled();
    expect(scripted.requests).toHaveLength(0);
  });

  it("refuses with 409 while Resend is not connected and records nothing", async () => {
    const { scripted, resend, stripe, gates, request, approve, decisionLogs } = setup({ env: {} });
    const gate = await request("client_email", email);

    const result = await approve(gate.id);

    expect(result.status).toBe(409);
    expect("error" in result.body && result.body.error).toBe(
      "Approval not recorded. Email delivery (Resend) is not connected. Set RESEND_API_KEY, AGENCYOS_EMAIL_FROM in the server environment.",
    );
    const stored = await gates.getByTenantAndId(TENANT, gate.id);
    expect(stored).toMatchObject({ status: "pending", effectRan: false, effectStatus: "idle" });
    expect(stored?.decidedBy).toBeUndefined();
    expect(stored?.decidedAt).toBeUndefined();
    expect(await decisionLogs(gate.correlationId)).toEqual([]);
    expect(resend).not.toHaveBeenCalled();
    expect(stripe).not.toHaveBeenCalled();
    expect(scripted.requests).toHaveLength(0);
  });

  it.each([
    "Lead <lead@client.test>",
    "lead@client.test, other@client.test",
    "lead@client.test\r\nBcc: other@client.test",
    "not-an-address",
  ])("refuses a stored recipient %j with 400 before the claim", async (to) => {
    const { scripted, resend, gates, store, approve, decisionLogs } = setup();
    const gate = await store("client_email", { ...email, to });

    const result = await approve(gate.id);

    expect(result).toMatchObject({ status: 400, body: { error: expect.stringContaining("one email address") } });
    expect(await gates.getByTenantAndId(TENANT, gate.id)).toMatchObject({ status: "pending", effectStatus: "idle" });
    expect(await decisionLogs(gate.correlationId)).toEqual([]);
    expect(resend).not.toHaveBeenCalled();
    expect(scripted.requests).toHaveLength(0);
  });

  // The request and pre-claim checks copy the adapter's rule; this keeps them from drifting apart.
  it.each([
    { label: "a plain address", to: "lead@client.test" },
    { label: "a padded address", to: " lead@client.test " },
    { label: "a display name", to: "Lead <lead@client.test>" },
    { label: "two addresses", to: "lead@client.test; other@client.test" },
    { label: "a doubled @", to: "lead@@client.test" },
    { label: "a domain without a dot", to: "lead@client" },
    { label: "a 320-character address", to: `${"a".repeat(308)}@client.test` },
    { label: "a 321-character address", to: `${"a".repeat(309)}@client.test` },
  ])("refuses $label when requested, and before the claim, exactly when the Resend adapter would", async ({ to }) => {
    const probe = createScriptedFetch([RESEND_SENT]);
    const adapterAccepts = await createResendHttpClient(RESEND_ENV, { fetch: probe.fetch })
      .sendEmail({ ...email, to }).then(() => true, () => false);
    const { service, store, approve } = setup({ steps: [RESEND_SENT] });
    const requested = await handleRequestPolicyGate({ session: operator, service,
      body: { actionType: "client_email", payload: { ...email, to } } });
    const stored = await store("client_email", { ...email, to });

    expect(requested.status).toBe(adapterAccepts ? 201 : 400);
    expect((await approve(stored.id)).status).toBe(adapterAccepts ? 200 : 400);
  });

  it("records a Resend refusal as failed with Resend's explanation", async () => {
    const { scripted, gates, request, approve, decisionLogs } = setup({
      steps: [resendError(422, "validation_error", "The domain example.test is not verified.")],
    });
    const gate = await request("client_email", email);

    const result = await approve(gate.id);

    expect(result.status).toBe(502);
    expect("error" in result.body && result.body.error).toMatch(
      /^Nothing left AgencyOS\. .*The domain example\.test is not verified\. The action can be requested again\.$/,
    );
    const stored = await gates.getByTenantAndId(TENANT, gate.id);
    expect(stored).toMatchObject({ status: "approved", effectRan: false, effectStatus: "failed",
      effectError: expect.stringContaining("is not verified") });
    expect(stored?.effectReference).toBeUndefined();
    expect(await decisionLogs(gate.correlationId)).toEqual([
      expect.objectContaining({ status: "error", output: expect.objectContaining({ effectStatus: "failed" }) }),
    ]);
    expect(await approve(gate.id)).toMatchObject({ status: 409 });
    expect(scripted.requests).toHaveLength(1);
  });

  it("records a lost response as unknown and never sends again", async () => {
    const lost = () => new TypeError("socket hang up");
    const { scripted, gates, request, approve } = setup({ steps: [lost(), lost(), lost()] });
    const gate = await request("client_email", email);

    const result = await approve(gate.id);

    expect(result).toEqual({ status: 503, body: { error: "Effect outcome requires manual reconciliation" } });
    expect(await gates.getByTenantAndId(TENANT, gate.id)).toMatchObject({
      status: "approved", effectRan: false, effectStatus: "unknown",
      effectError: expect.stringContaining("could not be reached") });
    expect(await approve(gate.id)).toMatchObject({ status: 409 });
    // integrationRequest retried the keyed write itself; every attempt carried the same key.
    expect(new Set(scripted.requests.map((sent) => sent.headers["idempotency-key"])))
      .toEqual(new Set([`policy-gate/${gate.id}`]));
  });

  it("makes one provider call for two concurrent approvals", async () => {
    const { scripted, request, approve } = setup({ steps: [RESEND_SENT] });
    const gate = await request("client_email", email);

    const results = await Promise.all([approve(gate.id), approve(gate.id)]);

    expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
    expect(scripted.requests).toHaveLength(1);
  });

  it("returns the sent gate when only the success log entry cannot be written", async () => {
    const { scripted, gates, actionLogs, request, approve } = setup({ steps: [RESEND_SENT] });
    const gate = await request("client_email", email);
    const append = actionLogs.append.bind(actionLogs);
    vi.spyOn(actionLogs, "append").mockImplementation((entry) =>
      entry.toolName === "policyGates.approve" && entry.status === "success"
        ? Promise.reject(new Error("Database unavailable"))
        : append(entry));
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const result = await approve(gate.id);

    expect(result).toMatchObject({ status: 200, body: { effectStatus: "succeeded",
      effectReference: { provider: "resend", id: RESEND_SENT.json.id } } });
    expect(scripted.requests).toHaveLength(1);
    expect(await gates.getByTenantAndId(TENANT, gate.id)).toMatchObject({ effectStatus: "succeeded" });
    expect(logged).toHaveBeenCalledWith(expect.stringContaining(`gate ${gate.id} is recorded`));
    expect(logged.mock.calls.flat().join(" ")).not.toContain("Database unavailable");
    logged.mockRestore();
  });

  it("answers 502 with Resend's refusal when the failure's log entry cannot be written", async () => {
    const world = setup({ steps: [resendError(422, "validation_error", "The domain example.test is not verified.")] });
    const gate = await world.request("client_email", email);
    refuseErrorEntries(world);
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const result = await world.approve(gate.id);

    expect(result).toMatchObject({ status: 502, body: { error: expect.stringMatching(
      /^Nothing left AgencyOS\. .*The domain example\.test is not verified\. The action can be requested again\.$/) } });
    expect(await world.gates.getByTenantAndId(TENANT, gate.id)).toMatchObject({ status: "approved",
      effectRan: false, effectStatus: "failed", effectError: expect.stringContaining("is not verified") });
    expect(logged.mock.calls.flat().join(" ")).toBe(
      `[policy-gates] gate ${gate.id} is recorded, but the policyGates.approve error entry failed: MongoNetworkError`);
    expect(world.scripted.requests).toHaveLength(1);
    logged.mockRestore();
  });

  it("approves a dry-run gate without checking or contacting a provider", async () => {
    const { resend, gates, approve } = setup({ env: {} });
    const gate = await gates.create({ tenantId: TENANT, actionType: "client_email",
      payload: { to: "lead@example.test" }, requestedBy: "operator", correlationId: "dry", dryRun: true });

    const result = await approve(gate.id);

    expect(result).toMatchObject({ status: 200, body: { effectRan: true, effectReceipt: { mode: "dry-run" } } });
    expect(resend).not.toHaveBeenCalled();
  });
});

describe("sow_send effect", () => {
  const createSow = async (
    world: ReturnType<typeof setup>,
    contactEmail: string | undefined = "owner@client.test",
  ) => {
    const project = await world.createProject(contactEmail);
    const sow = await world.artifacts.create({ tenantId: TENANT, projectId: project.id, kind: "sow",
      title: "Website rebuild", body: "Scope, timeline and price." });
    return { project, sow };
  };

  it("stores the recipient, subject and body when the send is requested", async () => {
    const world = setup();
    const { project, sow } = await createSow(world);

    const gate = await world.request("sow_send",
      { artifactId: sow.id, projectId: project.id, title: sow.title }, project.id);

    expect(gate.payload).toEqual({ artifactId: sow.id, projectId: project.id, title: sow.title,
      to: "owner@client.test", subject: "Statement of work: Website rebuild",
      body: "Scope, timeline and price.", clientId: project.clientId, sowSnapshot: 1 });
    expect(hasSowSnapshot(gate.payload)).toBe(true);
    expect(world.scripted.requests).toHaveLength(0);
  });

  it("emails exactly what was stored, even after the Client's contact email changes", async () => {
    const world = setup({ steps: [RESEND_SENT] });
    const { project, sow } = await createSow(world);
    const gate = await world.request("sow_send", { artifactId: sow.id, projectId: project.id }, project.id);
    const client = (await world.clients.getByTenantAndId(TENANT, project.clientId))!;
    vi.spyOn(world.clients, "getByTenantAndId").mockResolvedValue({ ...client, contactEmail: "new@client.test" });

    const result = await world.approve(gate.id);

    expect(result).toMatchObject({ status: 200, body: { effectStatus: "succeeded",
      effectReference: { provider: "resend", id: RESEND_SENT.json.id } } });
    expect(world.scripted.requests).toHaveLength(1);
    expect(world.scripted.requests[0]).toMatchObject({
      headers: { "idempotency-key": `policy-gate/${gate.id}` },
      json: { to: ["owner@client.test"], subject: "Statement of work: Website rebuild",
        text: "Scope, timeline and price." },
    });
  });

  it("records its own recipient, whatever the request carried", async () => {
    const world = setup();
    const { project, sow } = await createSow(world);

    const gate = await world.request("sow_send",
      { artifactId: sow.id, projectId: project.id, to: "someone@else.test", body: "Other" }, project.id);

    expect(gate.payload).toMatchObject({ to: "owner@client.test", body: "Scope, timeline and price." });
  });

  it("stores its own snapshot marker and recipient when the request carried both", async () => {
    const world = setup({ steps: [RESEND_SENT] });
    const { project, sow } = await createSow(world);

    const created = await handleRequestPolicyGate({ session: operator, service: world.service, body: {
      actionType: "sow_send", projectId: project.id,
      payload: { artifactId: sow.id, projectId: project.id, sowSnapshot: "from the request",
        to: "someone@else.test", subject: "Not the SOW", body: "Other text" } } });

    expect(created).toMatchObject({ status: 201, body: { payload: {
      to: "owner@client.test", subject: "Statement of work: Website rebuild",
      body: "Scope, timeline and price.", sowSnapshot: 1 } } });
    const gateId = created.status === 201 ? created.body.id : "";
    expect(await world.approve(gateId)).toMatchObject({ status: 200 });
    expect(world.scripted.requests[0]?.json).toMatchObject({ to: ["owner@client.test"],
      subject: "Statement of work: Website rebuild", text: "Scope, timeline and price." });
  });

  it("writes the marker over one the resolver is handed", async () => {
    const world = setup();
    const { project, sow } = await createSow(world);

    const payload = await world.effects.resolveRequest({ tenantId: TENANT, actionType: "sow_send",
      payload: { artifactId: sow.id, sowSnapshot: "from the request" }, projectId: project.id });

    expect(payload.sowSnapshot).toBe(1);
  });

  it("stores nothing when a refused request carried the marker and its own recipient", async () => {
    const world = setup();
    const project = await world.createProject();

    const result = await handleRequestPolicyGate({ session: operator, service: world.service, body: {
      actionType: "sow_send", projectId: project.id,
      payload: { artifactId: "no-such-artifact", projectId: project.id, sowSnapshot: 1,
        to: "someone@else.test", subject: "Not the SOW", body: "Other text" } } });

    expect(result).toEqual({ status: 400, body: { error: "The SOW artifact no longer exists on this Project." } });
    expect(await world.gates.listByTenant(TENANT)).toEqual([]);
  });

  it("stores a request for another action without the marker it carried", async () => {
    const world = setup();

    const created = await handleRequestPolicyGate({ session: operator, service: world.service,
      body: { actionType: "client_email", payload: { ...email, sowSnapshot: 1 } } });

    expect(created).toMatchObject({ status: 201 });
    const [gate] = await world.gates.listByTenant(TENANT);
    expect(gate?.payload).toEqual(email);
  });

  it.each([
    { label: "the artifact is missing", contactEmail: "owner@client.test", artifact: "missing",
      reason: "The SOW artifact no longer exists on this Project." },
    { label: "the artifact is not a SOW", contactEmail: "owner@client.test", artifact: "brief",
      reason: "The SOW artifact no longer exists on this Project." },
    { label: "the Client has no contact email", contactEmail: undefined, artifact: "sow",
      reason: "The Project's Client has no contact email." },
    { label: "the contact email has a display name", contactEmail: "Owner <owner@client.test>", artifact: "sow",
      reason: "The Client's contact email must be one email address such as name@example.com, without a display name." },
  ] as const)("refuses the request with 400 and queues nothing when $label", async ({ contactEmail, artifact, reason }) => {
    const { gates, artifacts, service, createProject } = setup();
    const project = await createProject(contactEmail);
    const artifactId = artifact === "missing" ? "no-such-artifact" : (await artifacts.create({
      tenantId: TENANT, projectId: project.id, kind: artifact, title: "Doc", body: "Body" })).id;

    const result = await handleRequestPolicyGate({ session: operator, service,
      body: { actionType: "sow_send", payload: { artifactId, projectId: project.id }, projectId: project.id } });

    expect(result).toEqual({ status: 400, body: { error: reason } });
    expect(await gates.listByTenant(TENANT)).toEqual([]);
  });

  it("refuses the request when the SOW belongs to another Project", async () => {
    const world = setup();
    const project = await world.createProject("owner@client.test");
    const other = await world.createProject("other@client.test");
    const sow = await world.artifacts.create({ tenantId: TENANT, projectId: other.id, kind: "sow",
      title: "Other rebuild", body: "Another Project's scope." });

    await expect(world.request("sow_send", { artifactId: sow.id, projectId: project.id }, project.id))
      .rejects.toEqual(new InvalidPolicyGateRequestError("The SOW artifact no longer exists on this Project."));
    expect(await world.gates.listByTenant(TENANT)).toEqual([]);
  });

  it.each([
    { label: "names only the artifact", extra: {} },
    { label: "carries its own recipient, subject and body",
      extra: { to: "someone@else.test", subject: "Not the SOW", body: "Other text" } },
    { label: "carries them with a marker AgencyOS never wrote",
      extra: { to: "someone@else.test", subject: "Not the SOW", body: "Other text", sowSnapshot: "1" } },
  ])("refuses with 400 a gate stored before the snapshot that $label, and leaves it deniable", async ({ extra }) => {
    const { scripted, resend, gates, service, approve, createProject, artifacts } = setup({ steps: [RESEND_SENT] });
    const project = await createProject("owner@client.test");
    const sow = await artifacts.create({ tenantId: TENANT, projectId: project.id, kind: "sow",
      title: "Website rebuild", body: "Scope, timeline and price." });
    const legacy = await gates.create({ tenantId: TENANT, actionType: "sow_send",
      payload: { artifactId: sow.id, projectId: project.id, title: sow.title, ...extra }, projectId: project.id,
      requestedBy: "operator", correlationId: "legacy" });

    const result = await approve(legacy.id);

    expect(result).toEqual({ status: 400, body: { error:
      "Approval not recorded. The saved action is invalid: It was requested before AgencyOS stored the recipient and content of a SOW send, so what it would send cannot be shown. Deny it and request a corrected action." } });
    expect(await gates.getByTenantAndId(TENANT, legacy.id)).toMatchObject({ status: "pending", effectStatus: "idle" });
    expect(resend).not.toHaveBeenCalled();
    expect(scripted.requests).toHaveLength(0);
    expect(await service.deny({ tenantId: TENANT, gateId: legacy.id, decidedBy: "operator", correlationId: "deny" }))
      .toMatchObject({ status: "denied", effectRan: false });
  });

  it("refuses with 400 a stored recipient that is not one address", async () => {
    const { scripted, gates, approve } = setup({ steps: [RESEND_SENT] });
    const gate = await gates.create({ tenantId: TENANT, actionType: "sow_send",
      payload: { artifactId: "sow-1", to: "a@client.test, b@client.test", subject: "SOW", body: "Body",
        sowSnapshot: 1 },
      requestedBy: "operator", correlationId: "tampered" });

    expect(await approve(gate.id)).toMatchObject({ status: 400,
      body: { error: expect.stringContaining("The recipient must be one email address") } });
    expect(scripted.requests).toHaveLength(0);
  });
});

describe("invoice_or_deposit effect", () => {
  const depositPayload = (projectId: string) => ({ kind: "deposit", amount: 1250.5, projectId, currency: "usd" });

  it("creates one Checkout Session with the gate's key and stores an open Deposit request", async () => {
    const { scripted, depositRequests, request, approve, createProject } = setup({
      steps: [checkoutSession(125050)],
    });
    const project = await createProject();
    const gate = await request("invoice_or_deposit", depositPayload(project.id), project.id);

    const result = await approve(gate.id);

    expect(result).toMatchObject({ status: 200, body: { effectStatus: "succeeded",
      effectReference: { provider: "stripe", id: SESSION_ID, url: SESSION_URL } } });
    expect(scripted.requests).toHaveLength(1);
    const sent = scripted.requests[0]!;
    expect(sent).toMatchObject({ method: "POST", url: "https://api.stripe.com/v1/checkout/sessions",
      headers: { "idempotency-key": `policy-gate/${gate.id}` } });
    const form = new URLSearchParams(sent.body);
    expect(form.get("line_items[0][price_data][unit_amount]")).toBe("125050");
    expect(form.get("metadata[gateId]")).toBe(gate.id);
    expect(form.get("metadata[tenantId]")).toBe(TENANT);
    expect(await depositRequests.listByProject(TENANT, project.id)).toEqual([
      expect.objectContaining({ tenantId: TENANT, projectId: project.id, gateId: gate.id,
        sessionId: SESSION_ID, url: SESSION_URL, amount: 1250.5, currency: "usd", status: "open",
        expiresAt: new Date(EXPIRES_AT * 1000).toISOString() }),
    ]);
  });

  it.each([
    { name: "a publishable key", env: { ...CONNECTED, STRIPE_SECRET_KEY: "pk_test_placeholder" }, variable: "STRIPE_SECRET_KEY" },
    { name: "a relative app URL", env: { ...CONNECTED, AGENCYOS_APP_URL: "agencyos.example.test" }, variable: "AGENCYOS_APP_URL (or AUTH_URL)" },
  ])("refuses with 409 before the claim when Stripe has $name", async ({ env, variable }) => {
    const { scripted, stripe, gates, depositRequests, request, approve, createProject } = setup({ env });
    const project = await createProject();
    const gate = await request("invoice_or_deposit", depositPayload(project.id), project.id);

    const result = await approve(gate.id);

    expect(result).toMatchObject({ status: 409,
      body: { error: expect.stringContaining(`Approval not recorded. ${variable} is set but cannot be used.`) } });
    expect(await gates.getByTenantAndId(TENANT, gate.id)).toMatchObject({ status: "pending", effectStatus: "idle" });
    expect(await depositRequests.listByProject(TENANT, project.id)).toEqual([]);
    expect(stripe).not.toHaveBeenCalled();
    expect(scripted.requests).toHaveLength(0);
  });

  it("refuses with 409 while Stripe is not connected", async () => {
    const { scripted, stripe, gates, request, approve, createProject } = setup({ env: RESEND_ENV });
    const project = await createProject();
    const gate = await request("invoice_or_deposit", depositPayload(project.id), project.id);

    const result = await approve(gate.id);

    expect(result).toMatchObject({ status: 409,
      body: { error: expect.stringContaining("STRIPE_SECRET_KEY, AGENCYOS_APP_URL (or AUTH_URL)") } });
    expect(await gates.getByTenantAndId(TENANT, gate.id)).toMatchObject({ status: "pending" });
    expect(stripe).not.toHaveBeenCalled();
    expect(scripted.requests).toHaveLength(0);
  });

  it("refuses with 409 while the Stripe webhook is not configured, naming its variable", async () => {
    const { scripted, stripe, gates, depositRequests, request, approve, createProject } = setup({
      env: { ...RESEND_ENV, ...STRIPE_ENV },
    });
    const project = await createProject();
    const gate = await request("invoice_or_deposit", depositPayload(project.id), project.id);

    const result = await approve(gate.id);

    expect(result).toEqual({ status: 409, body: { error:
      "Approval not recorded. Stripe payment webhook is not connected. Set STRIPE_WEBHOOK_SECRET in the server environment." } });
    expect(await gates.getByTenantAndId(TENANT, gate.id)).toMatchObject({ status: "pending", effectStatus: "idle" });
    expect(await depositRequests.listByProject(TENANT, project.id)).toEqual([]);
    expect(stripe).not.toHaveBeenCalled();
    expect(scripted.requests).toHaveLength(0);
  });

  it("refuses with 503 before the claim when the Deposit request store is not ready", async () => {
    const { scripted, stripe, gates, depositRequests, request, approve, decisionLogs, createProject } = setup({
      steps: [checkoutSession(125050)],
    });
    const ready = vi.spyOn(depositRequests, "ready")
      .mockRejectedValueOnce(Object.assign(new Error("index build failed on db-host:27017"), { name: "MongoServerError" }));
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const project = await createProject();
    const gate = await request("invoice_or_deposit", depositPayload(project.id), project.id);

    const refused = await approve(gate.id);

    expect(refused).toEqual({ status: 503, body: { error:
      "Approval not recorded. AgencyOS cannot store the Deposit request right now, so nothing was sent and the gate stays pending. Try again in a minute." } });
    expect(await gates.getByTenantAndId(TENANT, gate.id)).toMatchObject({ status: "pending", effectStatus: "idle" });
    expect(await decisionLogs(gate.correlationId)).toEqual([]);
    expect(stripe).not.toHaveBeenCalled();
    expect(scripted.requests).toHaveLength(0);
    expect(logged.mock.calls.flat().join(" ")).not.toContain("db-host");
    logged.mockRestore();

    // Once the store is ready again the same gate goes through.
    expect(await approve(gate.id)).toMatchObject({ status: 200, body: { effectStatus: "succeeded" } });
    expect(ready).toHaveBeenCalledTimes(2);
    expect(scripted.requests).toHaveLength(1);
  });

  it.each([
    { label: "no amount", payload: {} },
    { label: "a fraction of a cent", payload: { amount: 10.005 } },
    { label: "another currency", payload: { amount: 100, currency: "eur" } },
    { label: "more than Stripe can charge", payload: { amount: 10_000_000_000 } },
  ])("refuses a stored Deposit with $label with 400 before the claim", async ({ payload }) => {
    const { scripted, stripe, gates, store, approve, createProject } = setup();
    const project = await createProject();
    const gate = await store("invoice_or_deposit", { ...payload, projectId: project.id }, project.id);

    expect((await approve(gate.id)).status).toBe(400);
    expect(await gates.getByTenantAndId(TENANT, gate.id)).toMatchObject({ status: "pending", effectStatus: "idle" });
    expect(stripe).not.toHaveBeenCalled();
    expect(scripted.requests).toHaveLength(0);
  });

  it("says why a stored Deposit above Stripe's maximum is refused", async () => {
    const { store, approve, createProject } = setup();
    const project = await createProject();
    const gate = await store("invoice_or_deposit",
      { ...depositPayload(project.id), amount: 10_000_000_000 }, project.id);

    expect(await approve(gate.id)).toMatchObject({ status: 400,
      body: { error: expect.stringContaining("Deposit amount is more than Stripe can charge ($9,999,999,999.99).") } });
  });

  it("refuses a stored Deposit for a Project that does not exist with 400 before the claim", async () => {
    const { scripted, stripe, gates, depositRequests, store, approve } = setup();
    const gate = await store("invoice_or_deposit", depositPayload("no-such-project"), "no-such-project");

    const result = await approve(gate.id);

    expect(result).toMatchObject({ status: 400,
      body: { error: expect.stringContaining("The Project no longer exists.") } });
    expect(await gates.getByTenantAndId(TENANT, gate.id)).toMatchObject({ status: "pending", effectStatus: "idle" });
    expect(await depositRequests.listByProject(TENANT, "no-such-project")).toEqual([]);
    expect(stripe).not.toHaveBeenCalled();
    expect(scripted.requests).toHaveLength(0);
  });

  it("records a Stripe refusal as failed and stores no Deposit request", async () => {
    const { gates, depositRequests, request, approve, createProject } = setup({
      steps: [{ status: 400, json: { error: { type: "invalid_request_error", message: "Not a valid URL" } } }],
    });
    const project = await createProject();
    const gate = await request("invoice_or_deposit", depositPayload(project.id), project.id);

    const result = await approve(gate.id);

    expect(result).toMatchObject({ status: 502, body: { error: expect.stringContaining("Not a valid URL") } });
    expect(await gates.getByTenantAndId(TENANT, gate.id)).toMatchObject({ effectStatus: "failed", effectRan: false });
    expect(await depositRequests.listByProject(TENANT, project.id)).toEqual([]);
  });

  it("records a Project read that fails after the claim as failed, and sends nothing to Stripe", async () => {
    const { scripted, stripe, gates, projects, depositRequests, request, approve, decisionLogs, createProject } =
      setup({ steps: [checkoutSession(125050)] });
    const project = await createProject();
    const gate = await request("invoice_or_deposit", depositPayload(project.id), project.id);
    // Approval reads the Project before the claim, and again after it.
    const read = projects.getByTenantAndId.bind(projects);
    vi.spyOn(projects, "getByTenantAndId").mockImplementationOnce(read).mockRejectedValueOnce(databaseError());
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const reason = "AgencyOS could not read the records this action needs.";

    const result = await approve(gate.id);

    expect(result).toEqual({ status: 502,
      body: { error: `Nothing left AgencyOS. ${reason} The action can be requested again.` } });
    expect(stripe).not.toHaveBeenCalled();
    expect(scripted.requests).toHaveLength(0);
    expect(await gates.getByTenantAndId(TENANT, gate.id)).toMatchObject({ status: "approved", effectRan: false,
      effectStatus: "failed", effectError: reason });
    expect(await depositRequests.listByProject(TENANT, project.id)).toEqual([]);
    expect(await decisionLogs(gate.correlationId)).toEqual([
      expect.objectContaining({ status: "error", output: { effectStatus: "failed", error: reason } }),
    ]);
    expect(logged.mock.calls.flat().join(" ")).toBe(
      `[policy-gates] gate ${gate.id}: the records its action needs could not be read, so nothing was sent: MongoNetworkError`);
    expect(await approve(gate.id)).toMatchObject({ status: 409 });
    logged.mockRestore();
  });

  it("records a Project deleted after the claim as failed with that reason", async () => {
    const { scripted, gates, projects, request, approve, createProject } = setup({ steps: [checkoutSession(125050)] });
    const project = await createProject();
    const gate = await request("invoice_or_deposit", depositPayload(project.id), project.id);
    const read = projects.getByTenantAndId.bind(projects);
    vi.spyOn(projects, "getByTenantAndId").mockImplementationOnce(read).mockResolvedValueOnce(null);

    const result = await approve(gate.id);

    expect(result).toEqual({ status: 502, body: { error:
      "Nothing left AgencyOS. The Project no longer exists. The action can be requested again." } });
    expect(await gates.getByTenantAndId(TENANT, gate.id)).toMatchObject({ effectStatus: "failed",
      effectError: "The Project no longer exists." });
    expect(scripted.requests).toHaveLength(0);
  });
});

describe("invoice_or_deposit effect when the Deposit request cannot be stored", () => {
  // The "Response" example of Expire a Checkout Session, trimmed, for this session:
  // https://docs.stripe.com/api/checkout/sessions/expire
  const EXPIRED = { status: 200, json: { id: SESSION_ID, object: "checkout.session", amount_total: 125050,
    currency: "usd", mode: "payment", payment_status: "unpaid", status: "expired", url: null } };
  // Stripe documents only that it "Returns an error if the Checkout Session has
  // already expired or isn't in an expireable state", so the session is read back.
  const NOT_EXPIRABLE = { status: 400,
    json: { error: { type: "invalid_request_error", message: "This Checkout Session is not in an expirable state." } } };
  // https://docs.stripe.com/api/checkout/sessions/retrieve
  const retrieved = (status: "open" | "complete" | "expired", paymentStatus = "unpaid") => ({ status: 200,
    json: { id: SESSION_ID, object: "checkout.session", amount_total: 125050, currency: "usd", mode: "payment",
      payment_status: paymentStatus, status, url: status === "open" ? SESSION_URL : null } });
  const TODAY = { status: "approved", effectStatus: "unknown", effectRan: false,
    effectError: "effect_completion_unconfirmed" };

  const depositPayload = (projectId: string) => ({ kind: "deposit", amount: 1250.5, projectId, currency: "usd" });

  const unrecorded = async (steps: ScriptedStep[]) => {
    const world = setup({ steps: [checkoutSession(125050), ...steps] });
    vi.spyOn(world.depositRequests, "create").mockRejectedValueOnce(new Error("Database unavailable"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const project = await world.createProject();
    const gate = await world.request("invoice_or_deposit", depositPayload(project.id), project.id);
    const result = await world.approve(gate.id);
    const stored = await world.gates.getByTenantAndId(TENANT, gate.id);
    const log = logged.mock.calls.flat().join(" ");
    logged.mockRestore();
    return { ...world, project, gate, result, stored, log };
  };

  it("keys the expiry by gate", () => {
    expect(policyGateExpireIdempotencyKey("gate-1")).toBe("policy-gate/gate-1/expire");
    expect(policyGateExpireIdempotencyKey("gate-1")).toBe(`${policyGateIdempotencyKey("gate-1")}/expire`);
  });

  it("expires the session it could not record and leaves the gate unknown, marked expired", async () => {
    const { scripted, stripe, depositRequests, project, gate, result, stored, log, decisionLogs } =
      await unrecorded([EXPIRED]);

    expect(result).toEqual({ status: 503, body: { error: "Effect outcome requires manual reconciliation" } });
    expect(scripted.requests.map((sent) => [sent.method, sent.url, sent.headers["idempotency-key"], sent.body]))
      .toEqual([
        ["POST", "https://api.stripe.com/v1/checkout/sessions", `policy-gate/${gate.id}`, expect.any(String)],
        ["POST", `https://api.stripe.com/v1/checkout/sessions/${SESSION_ID}/expire`, `policy-gate/${gate.id}/expire`,
          undefined],
      ]);
    expect(scripted.remaining()).toBe(0);
    expect(stripe).toHaveBeenCalledTimes(1);
    expect(stored).toMatchObject({ ...TODAY,
      effectReference: { provider: "stripe", id: SESSION_ID, url: SESSION_URL, sessionStatus: "expired" } });
    expect(await depositRequests.listByProject(TENANT, project.id)).toEqual([]);
    expect(await decisionLogs(gate.correlationId)).toEqual([
      expect.objectContaining({ status: "error", output: { completionUnconfirmed: true, recoverable: false,
        effectReference: { provider: "stripe", id: SESSION_ID, url: SESSION_URL, sessionStatus: "expired" } } }),
    ]);
    expect(log).toBe("");
  });

  it("answers 503 for the expired session when the failure's log entry cannot be written", async () => {
    const world = setup({ steps: [checkoutSession(125050), EXPIRED] });
    vi.spyOn(world.depositRequests, "create").mockRejectedValueOnce(new Error("Database unavailable"));
    const project = await world.createProject();
    const gate = await world.request("invoice_or_deposit", depositPayload(project.id), project.id);
    refuseErrorEntries(world);
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const result = await world.approve(gate.id);

    expect(result).toEqual({ status: 503, body: { error: "Effect outcome requires manual reconciliation" } });
    expect(await world.gates.getByTenantAndId(TENANT, gate.id)).toMatchObject({ ...TODAY,
      effectReference: { provider: "stripe", id: SESSION_ID, url: SESSION_URL, sessionStatus: "expired" } });
    expect(logged.mock.calls.flat().join(" ")).toBe(
      `[policy-gates] gate ${gate.id} is recorded, but the policyGates.approve error entry failed: MongoNetworkError`);
    expect(world.scripted.remaining()).toBe(0);
    logged.mockRestore();
  });

  it("marks a session Stripe had already expired as expired", async () => {
    const { scripted, stored } = await unrecorded([NOT_EXPIRABLE, retrieved("expired")]);

    expect(stored?.effectReference).toEqual({ provider: "stripe", id: SESSION_ID, url: SESSION_URL,
      sessionStatus: "expired" });
    expect(scripted.requests.map((sent) => sent.method)).toEqual(["POST", "POST", "GET"]);
  });

  it.each(["paid", "unpaid"])("marks a session already completed (%s) as complete, never expired", async (paymentStatus) => {
    const { result, stored } = await unrecorded([NOT_EXPIRABLE, retrieved("complete", paymentStatus)]);

    expect(result.status).toBe(503);
    expect(stored).toMatchObject({ ...TODAY,
      effectReference: { provider: "stripe", id: SESSION_ID, url: SESSION_URL, sessionStatus: "complete" } });
  });

  it.each([
    { label: "a server error", steps: [{ status: 500 }, { status: 500 }, { status: 500 }] },
    { label: "no answer", steps: [new TypeError("socket hang up"), new TypeError("socket hang up"),
      new TypeError("socket hang up")] },
    { label: "a refusal for a session still open", steps: [NOT_EXPIRABLE, retrieved("open")] },
    { label: "a refusal for a session that cannot be read back", steps: [NOT_EXPIRABLE, { status: 500 },
      { status: 500 }, { status: 500 }] },
    { label: "an answer it cannot read", steps: [{ status: 200, json: { object: "checkout.session" } }] },
  ])("leaves the gate exactly as before when the expiry meets $label", async ({ steps }) => {
    const { scripted, result, stored, gate, log } = await unrecorded(steps);

    expect(result).toEqual({ status: 503, body: { error: "Effect outcome requires manual reconciliation" } });
    expect(scripted.remaining()).toBe(0);
    expect(stored).toMatchObject(TODAY);
    expect(stored?.effectReference).toEqual({ provider: "stripe", id: SESSION_ID, url: SESSION_URL });
    expect(log).toContain(`[policy-gates] gate ${gate.id}: Checkout Session ${SESSION_ID} was not expired:`);
  });

  it("keeps the key out of the gate and the log when the expiry is refused", async () => {
    const refusal = { status: 401,
      json: { error: { type: "invalid_request_error", message: `Invalid API Key provided: ${STRIPE_ENV.STRIPE_SECRET_KEY}` } } };
    const { stored, log } = await unrecorded([refusal, refusal]);

    expect(log).toContain("[redacted]");
    expect(log).not.toContain(STRIPE_ENV.STRIPE_SECRET_KEY);
    expect(JSON.stringify(stored)).not.toContain(STRIPE_ENV.STRIPE_SECRET_KEY);
    expect(stored?.effectReference).not.toHaveProperty("sessionStatus");
  });

  it("logs only the class of an error that is not an integration failure", async () => {
    const world = setup({ steps: [checkoutSession(125050)] });
    const client = createStripeHttpClient(STRIPE_ENV, { fetch: world.scripted.fetch });
    world.stripe.mockReturnValue({ ...client, expireCheckoutSession: () => {
      throw Object.assign(new Error("connect to db-host:27017 failed"), { name: "MongoServerError" });
    } });
    vi.spyOn(world.depositRequests, "create").mockRejectedValueOnce(new Error("Database unavailable"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const project = await world.createProject();
    const gate = await world.request("invoice_or_deposit", depositPayload(project.id), project.id);

    expect((await world.approve(gate.id)).status).toBe(503);

    expect(logged.mock.calls.flat().join(" ")).toBe(
      `[policy-gates] gate ${gate.id}: Checkout Session ${SESSION_ID} was not expired: MongoServerError`);
    expect((await world.gates.getByTenantAndId(TENANT, gate.id))?.effectReference)
      .toEqual({ provider: "stripe", id: SESSION_ID, url: SESSION_URL });
    logged.mockRestore();
  });

  it("expires at most once for two concurrent approvals, and never again on a later one", async () => {
    const { scripted, depositRequests, request, approve, createProject } = setup({
      steps: [checkoutSession(125050), EXPIRED],
    });
    vi.spyOn(depositRequests, "create").mockRejectedValueOnce(new Error("Database unavailable"));
    const project = await createProject();
    const gate = await request("invoice_or_deposit", depositPayload(project.id), project.id);

    const results = await Promise.all([approve(gate.id), approve(gate.id)]);
    const again = await approve(gate.id);

    expect(results.map((result) => result.status).sort()).toEqual([409, 503]);
    expect(again.status).toBe(409);
    expect(scripted.requests.map((sent) => sent.url)).toEqual([
      "https://api.stripe.com/v1/checkout/sessions",
      `https://api.stripe.com/v1/checkout/sessions/${SESSION_ID}/expire`,
    ]);
  });

  it("never expires a session whose Deposit request was stored although storing it reported a failure", async () => {
    const world = setup({ steps: [checkoutSession(125050)] });
    // The insert is carried out, but its answer is lost on the way back.
    const store = world.depositRequests.create;
    vi.spyOn(world.depositRequests, "create").mockImplementationOnce(async (input) => {
      await store(input);
      throw new Error("Connection reset after the write");
    });
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const project = await world.createProject();
    const gate = await world.request("invoice_or_deposit", depositPayload(project.id), project.id);

    const result = await world.approve(gate.id);

    expect(result).toEqual({ status: 503, body: { error: "Effect outcome requires manual reconciliation" } });
    expect(world.scripted.requests.map((sent) => sent.url)).toEqual(["https://api.stripe.com/v1/checkout/sessions"]);
    expect(world.scripted.remaining()).toBe(0);
    expect(await world.gates.getByTenantAndId(TENANT, gate.id)).toMatchObject(TODAY);
    expect((await world.gates.getByTenantAndId(TENANT, gate.id))?.effectReference)
      .toEqual({ provider: "stripe", id: SESSION_ID, url: SESSION_URL });
    expect(await world.depositRequests.listByProject(TENANT, project.id)).toEqual([
      expect.objectContaining({ gateId: gate.id, sessionId: SESSION_ID, url: SESSION_URL, status: "open" }),
    ]);
    expect(logged.mock.calls.flat().join(" ")).toBe(
      `[policy-gates] gate ${gate.id}: Checkout Session ${SESSION_ID} was not expired: a Deposit request is stored for it.`);
    logged.mockRestore();
  });

  it("does not expire the session when it cannot read whether a Deposit request is stored for it", async () => {
    const world = setup({ steps: [checkoutSession(125050)] });
    vi.spyOn(world.depositRequests, "create").mockRejectedValueOnce(new Error("Database unavailable"));
    vi.spyOn(world.depositRequests, "getBySessionId").mockRejectedValueOnce(
      Object.assign(new Error("connect to db-host:27017 failed"), { name: "MongoServerSelectionError" }));
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const project = await world.createProject();
    const gate = await world.request("invoice_or_deposit", depositPayload(project.id), project.id);

    const result = await world.approve(gate.id);

    expect(result).toEqual({ status: 503, body: { error: "Effect outcome requires manual reconciliation" } });
    expect(world.scripted.requests.map((sent) => sent.url)).toEqual(["https://api.stripe.com/v1/checkout/sessions"]);
    expect(await world.gates.getByTenantAndId(TENANT, gate.id)).toMatchObject(TODAY);
    expect((await world.gates.getByTenantAndId(TENANT, gate.id))?.effectReference)
      .toEqual({ provider: "stripe", id: SESSION_ID, url: SESSION_URL });
    expect(logged.mock.calls.flat().join(" ")).toBe(
      `[policy-gates] gate ${gate.id}: Checkout Session ${SESSION_ID} was not expired: AgencyOS could not read whether a Deposit request is stored for it (MongoServerSelectionError).`);
    logged.mockRestore();
  });
});

describe("a live action requested through POST /api/policy-gates", () => {
  const deposit = (projectId: string | undefined, fields: Record<string, unknown>) =>
    ({ actionType: "invoice_or_deposit", projectId, payload: { kind: "deposit", projectId, ...fields } });

  it.each([
    { label: "a Deposit above Stripe's maximum", body: (projectId: string) => deposit(projectId, { amount: 10_000_000_000 }),
      reason: "Deposit amount is more than Stripe can charge ($9,999,999,999.99)." },
    { label: "a Deposit of a fraction of a cent", body: (projectId: string) => deposit(projectId, { amount: 10.005 }),
      reason: "The Deposit amount must be a positive number of dollars in whole cents." },
    { label: "a Deposit in another currency",
      body: (projectId: string) => deposit(projectId, { amount: 100, currency: "eur" }),
      reason: "Deposits are collected in US dollars only." },
    { label: "a Deposit with no amount", body: (projectId: string) => deposit(projectId, {}),
      reason: "The Deposit amount must be a positive number of dollars in whole cents." },
    { label: "a Deposit for a Project that does not exist", body: () => deposit("no-such-project", { amount: 100 }),
      reason: "The Project no longer exists." },
    { label: "a Deposit that names no Project", body: () => deposit(undefined, { amount: 100 }),
      reason: "The Deposit names no Project." },
    { label: "an email to a recipient with a display name",
      body: () => ({ actionType: "client_email", payload: { ...email, to: "Lead <lead@client.test>" } }),
      reason: "The recipient must be one email address such as name@example.com, without a display name." },
    { label: "an email with an empty subject",
      body: () => ({ actionType: "client_email", payload: { ...email, subject: "" } }),
      reason: "The email has no subject." },
    { label: "an email with an empty body",
      body: () => ({ actionType: "client_email", payload: { ...email, body: "" } }),
      reason: "The email has no body." },
  ])("refuses $label with 400 and the reason approval would give, and queues nothing", async ({ body, reason }) => {
    const { scripted, gates, actionLogs, service, createProject } = setup();
    const project = await createProject();

    const result = await handleRequestPolicyGate({ session: operator, service,
      body: { ...body(project.id), correlationId: "corr-refused" } });

    expect(result).toEqual({ status: 400, body: { error: reason } });
    expect(await gates.listByTenant(TENANT)).toEqual([]);
    expect(await actionLogs.listByCorrelationId(TENANT, "corr-refused")).toEqual([]);
    expect(scripted.requests).toHaveLength(0);
  });

  it("queues a Deposit and an email it can perform exactly as they were requested", async () => {
    const { gates, service, createProject } = setup();
    const project = await createProject();
    const requests = [
      deposit(project.id, { amount: 1250.5, currency: "usd" }),
      { actionType: "invoice_or_deposit", projectId: project.id, payload: { amount: 2500 } },
      { actionType: "client_email", payload: email },
    ];

    for (const body of requests) {
      const result = await handleRequestPolicyGate({ session: operator, service, body });
      expect(result).toMatchObject({ status: 201, body: { status: "pending" } });
      const gate = result.status === 201 ? await gates.getByTenantAndId(TENANT, result.body.id) : null;
      expect(gate?.payload).toEqual(body.payload);
    }
    expect(await gates.listByTenant(TENANT)).toHaveLength(3);
  });

  it("queues nothing when the Deposit's Project cannot be read", async () => {
    const { gates, actionLogs, projects, service, createProject } = setup();
    const project = await createProject();
    const unreadable = databaseError();
    vi.spyOn(projects, "getByTenantAndId").mockRejectedValueOnce(unreadable);

    await expect(handleRequestPolicyGate({ session: operator, service,
      body: { ...deposit(project.id, { amount: 100 }), correlationId: "corr-unread" } })).rejects.toBe(unreadable);
    expect(await gates.listByTenant(TENANT)).toEqual([]);
    expect(await actionLogs.listByCorrelationId(TENANT, "corr-unread")).toEqual([]);
  });
});
