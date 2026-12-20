import { afterEach, describe, expect, it, vi } from "vitest";
import { handleDecidePolicyGate } from "@/lib/policy-gates/policy-gates-api";
import type { ScriptedStep } from "@/lib/integrations/testing/scripted-fetch";
import type { PolicyGate } from "@/lib/policy-gates/schemas";
import {
  decisionChangesQueue,
  describeDecisionResult,
  describeGateAction,
  describeGateConnection,
  describeGateOutcome,
  httpsUrl,
} from "./gate-display";
import {
  checkoutSession,
  createGateWorld,
  email,
  lostResponse,
  operator,
  produceEveryOutcome,
  RESEND_REFUSED,
  RESEND_SENT,
  SESSION_ID,
  SESSION_URL,
  TENANT,
} from "./testing/gate-world";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("describeGateOutcome for every state the service leaves a gate in", () => {
  it("never says a gate succeeded unless the provider's reference was saved", async () => {
    const world = createGateWorld();
    const gates = await produceEveryOutcome(world);

    expect(describeGateOutcome(gates.denied)).toEqual({
      tone: "neutral", title: "Denied. Nothing was sent or charged." });
    expect(describeGateOutcome(gates.sent)).toEqual({
      tone: "success",
      title: "Sent through Resend.",
      reference: { label: "Resend message id", id: RESEND_SENT.json.id },
    });
    expect(describeGateOutcome(gates.checkout)).toEqual({
      tone: "success",
      title: "Stripe Checkout Session created.",
      next: "The Deposit is credited to the Project once Stripe confirms the payment.",
      reference: { label: "Checkout Session id", id: SESSION_ID, href: SESSION_URL },
    });
    expect(describeGateOutcome(gates.failed)).toEqual({
      tone: "failure",
      title: "Failed. Nothing left AgencyOS.",
      reason: expect.stringContaining("The domain example.test is not verified."),
      next: "The action can be requested again.",
      reference: undefined,
    });
    expect(describeGateOutcome(gates.unknown)).toEqual({
      tone: "attention",
      title: "Outcome unknown. Resend may have acted.",
      reason: expect.stringContaining("could not be reached"),
      next: "Look in Resend's sent emails for this email to lead@client.test before requesting it again.",
      reference: undefined,
    });
    // No link: AgencyOS did not record a Deposit request for this session.
    expect(describeGateOutcome(gates.unrecorded)).toEqual({
      tone: "attention",
      title: "Outcome unknown. Stripe may have acted.",
      reason: "AgencyOS could not record the result.",
      next: `Look in the Stripe Dashboard for a Checkout Session whose metadata has gateId ${gates.unrecorded.id}, and at the Project's Deposits, before requesting this Deposit again. Unless Checkout Session ${SESSION_ID} is listed in the Project's Deposits, a payment through it is not credited automatically, so do not send its link to the Client. While it is open it can be expired with Stripe's Expire a Checkout Session request (POST /v1/checkout/sessions/${SESSION_ID}/expire) before the Deposit is requested again.`,
      reference: { label: "Checkout Session id", id: SESSION_ID, href: undefined },
    });
    expect(gates.interrupted.effectStatus).toBe("running");
    expect(describeGateOutcome(gates.interrupted)).toEqual({
      tone: "attention",
      title: "Possibly interrupted.",
      next: "Approved, but the result was never recorded. If this does not change within a minute, AgencyOS stopped between calling Resend and recording what happened. Look in Resend's sent emails for this email to lead@client.test before requesting it again.",
      reference: undefined,
    });
    expect(describeGateOutcome(gates.dryRun)).toEqual({
      tone: "success", title: "Dry run recorded. Nothing was sent." });
    expect(describeGateOutcome(gates.dryRunUnrecorded)).toEqual({
      tone: "attention",
      title: "Dry run receipt not recorded. Nothing was sent.",
      next: "Recover the dry run to record its receipt.",
      recoverable: true,
    });
    expect(describeGateOutcome(gates.pendingEmail).title).toBe(
      "Waiting for a decision. Nothing has been sent or charged.");

    const successes = Object.values(gates)
      .filter((gate): gate is PolicyGate => "actionType" in gate)
      .filter((gate) => describeGateOutcome(gate).tone === "success");
    expect(successes.map((gate) => gate.id).sort()).toEqual(
      [gates.sent.id, gates.checkout.id, gates.dryRun.id].sort());
  });

  it("does not call a completion without a provider reference a success", async () => {
    const world = createGateWorld();
    const gate = await world.request("client_email", email);
    await world.gates.applyDecision("tenant-default", gate.id,
      { status: "approved", decidedBy: "operator", effectRan: false });
    await world.gates.completeEffect("tenant-default", gate.id);

    expect(describeGateOutcome(await world.stored(gate))).toEqual({
      tone: "attention",
      title: "Recorded as done, but no Resend reference was saved.",
      next: "Approvals made before AgencyOS was connected to Resend sent nothing. Look in Resend's sent emails for this email to lead@client.test before requesting it again.",
    });
  });

  it("links a Checkout Session only when its URL is https", () => {
    const gate = (url: string | undefined): PolicyGate => ({
      id: "gate-1", tenantId: "tenant-default", actionType: "invoice_or_deposit", status: "approved",
      payload: {}, requestedBy: "operator", correlationId: "corr", effectRan: true,
      effectStatus: "succeeded", effectReference: { provider: "stripe", id: "cs_test_1", url },
      createdAt: "2026-12-10T00:00:00.000Z",
    });

    for (const url of ["javascript:alert(1)", "http://checkout.stripe.com/c/pay/cs_test_1", "not a url", undefined]) {
      expect(describeGateOutcome(gate(url)).reference).toEqual({ label: "Checkout Session id", id: "cs_test_1", href: undefined });
    }
    expect(describeGateOutcome(gate(SESSION_URL)).reference?.href).toBe(SESSION_URL);
    expect(httpsUrl("https://checkout.stripe.com/x")).toBe("https://checkout.stripe.com/x");
  });

  it("offers no Checkout link for a Deposit gate that is still running or unknown", () => {
    const gate = (effectStatus: PolicyGate["effectStatus"]): PolicyGate => ({
      id: "gate-1", tenantId: "tenant-default", actionType: "invoice_or_deposit", status: "approved",
      payload: {}, requestedBy: "operator", correlationId: "corr", effectRan: false, effectStatus,
      effectReference: { provider: "stripe", id: "cs_test_1", url: SESSION_URL },
      createdAt: "2026-12-10T00:00:00.000Z",
    });

    for (const status of ["running", "unknown"] as const) {
      const outcome = describeGateOutcome(gate(status));
      expect(outcome.reference).toEqual({ label: "Checkout Session id", id: "cs_test_1", href: undefined });
      expect(outcome.next).toContain("a payment through it is not credited automatically");
      expect(outcome.next).toContain("POST /v1/checkout/sessions/cs_test_1/expire");
    }
    expect(describeGateOutcome({ ...gate("succeeded"), effectRan: true }).reference?.href).toBe(SESSION_URL);
  });

  it("shows the historical block reason instead of an outcome", async () => {
    const world = createGateWorld();
    const gate = await world.gates.create({ tenantId: "tenant-default", actionType: "client_email",
      payload: { executionMode: "dry-run" }, requestedBy: "operator", correlationId: "old" });

    expect(describeGateOutcome(gate)).toEqual({ tone: "attention",
      title: "Historical synthetic gate is undecided; format review is required before a decision. No effect was performed." });
  });
});

describe("describeGateOutcome for a Checkout Session AgencyOS could not record", () => {
  // The "Response" example of Expire a Checkout Session, trimmed, for this session:
  // https://docs.stripe.com/api/checkout/sessions/expire
  const EXPIRED = { status: 200, json: { id: SESSION_ID, object: "checkout.session", amount_total: 9900,
    currency: "usd", payment_status: "unpaid", status: "expired", url: null } };
  const NOT_EXPIRABLE = { status: 400,
    json: { error: { type: "invalid_request_error", message: "This Checkout Session is not in an expirable state." } } };
  // https://docs.stripe.com/api/checkout/sessions/retrieve
  const COMPLETE = { status: 200, json: { id: SESSION_ID, object: "checkout.session", amount_total: 9900,
    currency: "usd", payment_status: "paid", status: "complete", url: null } };

  // Today's text, kept whenever Stripe's answers do not say how the session ended.
  const expireByHand = (gateId: string) => ({
    tone: "attention",
    title: "Outcome unknown. Stripe may have acted.",
    reason: "AgencyOS could not record the result.",
    next: `Look in the Stripe Dashboard for a Checkout Session whose metadata has gateId ${gateId}, and at the Project's Deposits, before requesting this Deposit again. Unless Checkout Session ${SESSION_ID} is listed in the Project's Deposits, a payment through it is not credited automatically, so do not send its link to the Client. While it is open it can be expired with Stripe's Expire a Checkout Session request (POST /v1/checkout/sessions/${SESSION_ID}/expire) before the Deposit is requested again.`,
    reference: { label: "Checkout Session id", id: SESSION_ID, href: undefined },
  });

  const approveUnrecorded = async (expiry: ScriptedStep[]) => {
    const world = createGateWorld();
    const project = await world.createProject();
    const gate = await world.request("invoice_or_deposit",
      { kind: "deposit", amount: 99, projectId: project.id }, { projectId: project.id });
    vi.spyOn(world.depositRequests, "create").mockRejectedValueOnce(new Error("Database unavailable"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const decided = await world.decide(gate.id, "approve", [checkoutSession(9900), ...expiry]);
    return { ...decided, gate: await world.stored(gate) };
  };

  // The text claims only what is true either way: AgencyOS asked, and Stripe says the session is expired.
  it.each([
    { label: "Stripe expired it", expiry: [EXPIRED] },
    // Retrieve answers with the same Checkout Session object.
    { label: "Stripe refused because it had already expired", expiry: [NOT_EXPIRABLE, EXPIRED] },
  ])("says the session is expired, so nothing can be paid through it, and the Deposit can be requested again ($label)", async ({ expiry }) => {
    const { result, remaining, gate } = await approveUnrecorded(expiry);

    expect(remaining).toBe(0);
    expect(gate.effectReference?.sessionStatus).toBe("expired");
    expect(describeGateOutcome(gate)).toEqual({
      tone: "attention",
      title: "Checkout Session expired. Nothing can be paid through it.",
      reason: "AgencyOS could not record the result.",
      next: `AgencyOS could not record Checkout Session ${SESSION_ID}, so it asked Stripe to expire the session, and Stripe reports it expired: no payment can be made through it. The Deposit can be requested again.`,
      reference: { label: "Checkout Session id", id: SESSION_ID, href: undefined },
    });
    expect(describeDecisionResult("approve", result)).toEqual({
      error: "Outcome unknown: AgencyOS could not confirm what happened, and nothing will be retried. See Recent decisions for what to check.",
    });
  });

  it("says Stripe reports a completed session as complete, never as expired or paid, and to check the payment first", async () => {
    const { remaining, gate } = await approveUnrecorded([NOT_EXPIRABLE, COMPLETE]);

    expect(remaining).toBe(0);
    const outcome = describeGateOutcome(gate);
    expect(outcome).toEqual({
      tone: "attention",
      title: "Checkout complete in Stripe, but not recorded in AgencyOS.",
      reason: "AgencyOS could not record the result.",
      next: `Stripe reports Checkout Session ${SESSION_ID} as complete: Checkout was finished and the payment may still be processing. AgencyOS holds no Deposit request for it, so the payment is not credited to the Project automatically. Check the payment in the Stripe Dashboard before anything else, and do not request this Deposit again until you know whether it was paid.`,
      reference: { label: "Checkout Session id", id: SESSION_ID, href: undefined },
    });
    expect(JSON.stringify(outcome)).not.toMatch(/expired|requested again/);
    expect(outcome.title).not.toMatch(/paid/);
  });

  it.each([
    { label: "a server error", expiry: [{ status: 500 }, { status: 500 }, { status: 500 }] },
    { label: "no answer", expiry: [lostResponse(), lostResponse(), lostResponse()] },
    { label: "a refusal for a session still open", expiry: [NOT_EXPIRABLE,
      { ...COMPLETE, json: { ...COMPLETE.json, status: "open", payment_status: "unpaid" } }] },
  ])("keeps today's text exactly when the expiry meets $label", async ({ expiry }) => {
    const { result, remaining, gate } = await approveUnrecorded(expiry);

    expect(result.status).toBe(503);
    expect(remaining).toBe(0);
    expect(gate.effectReference).not.toHaveProperty("sessionStatus");
    expect(describeGateOutcome(gate)).toEqual(expireByHand(gate.id));
  });

  it("keeps today's text exactly, and the link working, when the Deposit request was stored although storing it reported a failure", async () => {
    const world = createGateWorld();
    const project = await world.createProject();
    const requested = await world.request("invoice_or_deposit",
      { kind: "deposit", amount: 99, projectId: project.id }, { projectId: project.id });
    const store = world.depositRequests.create;
    vi.spyOn(world.depositRequests, "create").mockImplementationOnce(async (input) => {
      await store(input);
      throw new Error("Connection reset after the write");
    });
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    // Only the create is scripted: an expiry would meet an unscripted request.
    const { result, requests, remaining } = await world.decide(requested.id, "approve", [checkoutSession(9900)]);
    const gate = await world.stored(requested);

    expect(result.status).toBe(503);
    expect([requests, remaining]).toEqual([1, 0]);
    expect(gate.effectReference).not.toHaveProperty("sessionStatus");
    expect(describeGateOutcome(gate)).toEqual(expireByHand(gate.id));
    expect(await world.depositRequests.listByProject(TENANT, project.id)).toEqual([
      expect.objectContaining({ gateId: gate.id, sessionId: SESSION_ID, status: "open" }),
    ]);
  });
});

describe("describeGateConnection", () => {
  it("names the missing variables of the gate's service and never a value", () => {
    const connection = describeGateConnection({ actionType: "client_email" },
      { AGENCYOS_EMAIL_FROM: "studio@example.test" });

    expect(connection).toEqual({
      kind: "not-connected",
      text: "Email delivery (Resend) is not connected, so approving is refused and the gate stays pending.",
      missing: ["RESEND_API_KEY"],
    });
    expect(JSON.stringify(connection)).not.toContain("studio@example.test");
  });

  it("says what approving does when the service is connected", () => {
    const env = { STRIPE_SECRET_KEY: "test-token", AGENCYOS_APP_URL: "https://agencyos.example.test",
      STRIPE_WEBHOOK_SECRET: "whsec_test_placeholder" };

    expect(describeGateConnection({ actionType: "invoice_or_deposit" }, env)).toEqual({
      kind: "connected",
      text: "Deposits (Stripe Checkout) is connected. Approving creates a Stripe Checkout link for this Deposit.",
    });
    expect(describeGateConnection({ actionType: "sow_send" },
      { RESEND_API_KEY: "test-token", AGENCYOS_EMAIL_FROM: "studio@example.test" })).toEqual({
      kind: "connected",
      text: "Email delivery (Resend) is connected. Approving sends this SOW, exactly as shown, through Resend.",
    });
    expect(describeGateConnection({ actionType: "sow_send" }, {})).toMatchObject({
      kind: "not-connected", missing: ["RESEND_API_KEY", "AGENCYOS_EMAIL_FROM"] });
    expect(JSON.stringify(describeGateConnection({ actionType: "invoice_or_deposit" }, env)))
      .not.toMatch(/test-token|whsec_test_placeholder/);
  });

  it("says a Deposit cannot be approved while the payment webhook is not configured", () => {
    const stripe = { STRIPE_SECRET_KEY: "test-token", AGENCYOS_APP_URL: "https://agencyos.example.test" };

    expect(describeGateConnection({ actionType: "invoice_or_deposit" }, stripe)).toEqual({
      kind: "not-connected",
      text: "The Stripe payment webhook is not connected, so no payment through a Checkout link would be credited. Approving is refused and the gate stays pending.",
      missing: ["STRIPE_WEBHOOK_SECRET"],
    });
    expect(describeGateConnection({ actionType: "invoice_or_deposit" }, {})).toEqual({
      kind: "not-connected",
      text: "Deposits (Stripe Checkout) is not connected, so approving is refused and the gate stays pending.",
      missing: ["STRIPE_SECRET_KEY", "AGENCYOS_APP_URL (or AUTH_URL)", "STRIPE_WEBHOOK_SECRET"],
    });
  });

  it("says approving is refused when a variable is set but unusable, naming it and not its value", () => {
    const resend = describeGateConnection({ actionType: "client_email" },
      { RESEND_API_KEY: "test-token", AGENCYOS_EMAIL_FROM: "not an address" });
    const stripe = describeGateConnection({ actionType: "invoice_or_deposit" },
      { STRIPE_SECRET_KEY: "pk_test_placeholder", AGENCYOS_APP_URL: "https://agencyos.example.test" });

    expect(resend).toEqual({
      kind: "unusable",
      text: expect.stringMatching(
        /^Email delivery \(Resend\) is set up, but approving is refused and the gate stays pending: AGENCYOS_EMAIL_FROM is set but cannot be used\./),
    });
    expect(stripe).toMatchObject({ kind: "unusable", text: expect.stringContaining("STRIPE_SECRET_KEY is set but cannot be used.") });
    for (const text of [JSON.stringify(resend), JSON.stringify(stripe)]) {
      expect(text).not.toMatch(/not an address|test-token|pk_test_placeholder/);
    }
  });

  it("matches what approval does for every connection state", async () => {
    const world = createGateWorld();
    const gate = await world.request("client_email", email);

    world.env.AGENCYOS_EMAIL_FROM = "not an address";
    const unusable = await world.decide(gate.id, "approve");
    expect(describeGateConnection(gate, world.env).kind).toBe("unusable");
    expect(unusable.result.status).toBe(409);
    expect(unusable.requests).toBe(0);

    world.env.AGENCYOS_EMAIL_FROM = "studio@example.test";
    expect(describeGateConnection(gate, world.env).kind).toBe("connected");
    expect((await world.decide(gate.id, "approve", [RESEND_SENT])).result.status).toBe(200);
  });

  it("matches what approval does while the payment webhook is not configured", async () => {
    const world = createGateWorld();
    const project = await world.createProject();
    const gate = await world.request("invoice_or_deposit",
      { kind: "deposit", amount: 500, projectId: project.id }, { projectId: project.id });

    delete world.env.STRIPE_WEBHOOK_SECRET;
    const refused = await world.decide(gate.id, "approve");
    expect(describeGateConnection(gate, world.env)).toMatchObject({ kind: "not-connected",
      missing: ["STRIPE_WEBHOOK_SECRET"] });
    expect(refused.result).toMatchObject({ status: 409,
      body: { error: expect.stringContaining("STRIPE_WEBHOOK_SECRET") } });
    expect(refused.requests).toBe(0);
    expect((await world.stored(gate)).status).toBe("pending");
  });

  it("promises a SOW send only for a gate whose approval would send it", async () => {
    const world = createGateWorld();
    const gates = await produceEveryOutcome(world);

    expect(describeGateConnection(gates.pendingSow, world.env)).toEqual({
      kind: "connected",
      text: "Email delivery (Resend) is connected. Approving sends this SOW, exactly as shown, through Resend.",
    });
    expect(describeGateConnection(gates.pendingLegacySow, world.env)).toEqual({
      kind: "connected",
      text: "Email delivery (Resend) is connected, but approving this SOW send is refused and the gate stays pending.",
    });
    expect(describeGateConnection({ actionType: "sow_send",
      payload: { to: "owner@client.test", subject: "Statement of work", sowSnapshot: 1 } }, world.env).text)
      .not.toContain("Approving sends");

    const refused = await world.decide(gates.pendingLegacySow.id, "approve", [RESEND_SENT]);
    expect(refused.result.status).toBe(400);
    expect(refused.requests).toBe(0);
    expect((await world.stored(gates.pendingLegacySow)).status).toBe("pending");
  });

  it("needs no service for a dry run", () => {
    expect(describeGateConnection({ actionType: "client_email", dryRun: true }, {})).toMatchObject({ kind: "dry-run" });
  });
});

describe("describeGateAction", () => {
  const UNRESOLVED_SOW = {
    kind: "unresolved",
    text: "Requested before AgencyOS stored the recipient and content of a SOW send, so approving is refused. Deny it and send the SOW again from the Project page.",
  };

  it("shows the recipient, subject and body a SOW send stored when it was requested", async () => {
    const world = createGateWorld();
    const gates = await produceEveryOutcome(world);

    expect(describeGateAction(gates.pendingSow)).toEqual({
      kind: "email",
      to: "owner@client.test",
      subject: "Statement of work: Website rebuild",
      excerpt: "Scope, timeline and price.",
    });
    expect(describeGateAction(gates.pendingLegacySow)).toEqual(UNRESOLVED_SOW);
    expect(describeGateAction(gates.pendingEmail)).toBeUndefined();
  });

  it.each([
    { label: "no recipient or content", payload: { artifactId: "sow-1", title: "Website rebuild" } },
    { label: "a recipient and content without the marker",
      payload: { artifactId: "sow-1", to: "someone@else.test", subject: "Not the SOW", body: "Other text" } },
    { label: "a marker AgencyOS never wrote",
      payload: { artifactId: "sow-1", to: "someone@else.test", subject: "Not the SOW", body: "Other text",
        sowSnapshot: true } },
    { label: "the marker but no body",
      payload: { artifactId: "sow-1", to: "owner@client.test", subject: "Statement of work", sowSnapshot: 1 } },
  ])("shows a SOW send whose payload has $label as unresolved, never as what approval sends", ({ payload }) => {
    expect(describeGateAction({ actionType: "sow_send", payload })).toEqual(UNRESOLVED_SOW);
  });

  it("shows as unresolved exactly the SOW send that approval refuses", async () => {
    const world = createGateWorld();
    const gates = await produceEveryOutcome(world);

    const refused = await world.decide(gates.pendingLegacySow.id, "approve", [RESEND_SENT]);

    expect(refused.result).toMatchObject({ status: 400,
      body: { error: expect.stringContaining("requested before AgencyOS stored the recipient and content") } });
    expect(refused.requests).toBe(0);
    expect((await world.stored(gates.pendingLegacySow)).status).toBe("pending");
    expect(describeGateAction(gates.pendingLegacySow)).toEqual(UNRESOLVED_SOW);
  });

  it("shortens a long body to its beginning", async () => {
    const world = createGateWorld();
    const project = await world.createProject();
    const sow = await world.createSow(project.id, `${"Scope. ".repeat(60)}End.`);
    const gate = await world.request("sow_send", { artifactId: sow.id, projectId: project.id },
      { projectId: project.id });

    const action = describeGateAction(gate);

    expect(action).toMatchObject({ kind: "email", excerpt: expect.stringMatching(/^Scope\. Scope\..*…$/) });
    expect(action?.kind === "email" && action.excerpt.length).toBeLessThanOrEqual(281);
  });
});

describe("describeDecisionResult for every answer of handleDecidePolicyGate", () => {
  it("reports a send, a Checkout Session and a denial with what the provider returned", async () => {
    const world = createGateWorld();
    const project = await world.createProject();
    const sent = await world.request("client_email", email);
    const deposit = await world.request("invoice_or_deposit",
      { kind: "deposit", amount: 500, projectId: project.id }, { projectId: project.id });
    const denied = await world.request("client_email", email);

    const approvedEmail = await world.decide(sent.id, "approve", [RESEND_SENT]);
    const approvedDeposit = await world.decide(deposit.id, "approve", [checkoutSession(50000)]);
    const deniedResult = await world.decide(denied.id, "deny");

    expect(describeDecisionResult("approve", approvedEmail.result)).toEqual({
      success: `Sent through Resend. Resend message id: ${RESEND_SENT.json.id}.` });
    expect(describeDecisionResult("approve", approvedDeposit.result)).toEqual({
      success: `Stripe Checkout Session created. Checkout Session id: ${SESSION_ID}.` });
    expect(describeDecisionResult("deny", deniedResult.result)).toEqual({
      success: "Denied. Nothing was sent or charged." });
    expect([approvedEmail, approvedDeposit, deniedResult].map(({ result }) => decisionChangesQueue(result.status)))
      .toEqual([true, true, true]);
  });

  it("passes on a refusal before the claim, which leaves the gate pending", async () => {
    const world = createGateWorld();
    delete world.env.RESEND_API_KEY;
    const gate = await world.request("client_email", email);
    // Stored without the request's check, like a gate queued before requests were checked.
    const invalid = await world.gates.create({ tenantId: TENANT, actionType: "client_email",
      payload: { ...email, to: "Lead <lead@client.test>" }, requestedBy: "agent-operator:user-operator",
      correlationId: "corr-stored" });

    const notConnected = await world.decide(gate.id, "approve");
    world.env.RESEND_API_KEY = "test-token";
    const refused = await world.decide(invalid.id, "approve");

    expect(notConnected.result.status).toBe(409);
    expect(describeDecisionResult("approve", notConnected.result)).toEqual({
      error: "Approval not recorded. Email delivery (Resend) is not connected. Set RESEND_API_KEY in the server environment.",
    });
    expect(refused.result.status).toBe(400);
    expect(describeDecisionResult("approve", refused.result).error).toMatch(
      /^Approval not recorded\. The saved action is invalid: The recipient must be one email address/);
    expect(decisionChangesQueue(refused.result.status)).toBe(false);
    expect((await world.stored(gate)).status).toBe("pending");
    expect((await world.stored(invalid)).status).toBe("pending");
    expect(notConnected.requests + refused.requests).toBe(0);
  });

  it("says nothing left AgencyOS when the provider refused after the claim", async () => {
    const world = createGateWorld();
    const gate = await world.request("client_email", email);

    const { result } = await world.decide(gate.id, "approve", [RESEND_REFUSED]);

    expect(result.status).toBe(502);
    expect(describeDecisionResult("approve", result).error).toMatch(
      /^Approved, but the action failed\. Nothing left AgencyOS\. .*not verified\. The action can be requested again\.$/);
    expect(decisionChangesQueue(result.status)).toBe(true);
  });

  it("passes on a store refusal before the claim, which sent nothing", async () => {
    const world = createGateWorld();
    const project = await world.createProject();
    const gate = await world.request("invoice_or_deposit",
      { kind: "deposit", amount: 500, projectId: project.id }, { projectId: project.id });
    vi.spyOn(world.depositRequests, "ready").mockRejectedValueOnce(new Error("Index build failed"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const { result, requests } = await world.decide(gate.id, "approve", [checkoutSession(50000)]);

    expect(result.status).toBe(503);
    expect(describeDecisionResult("approve", result)).toEqual({ error:
      "Approval not recorded. AgencyOS cannot store the Deposit request right now, so nothing was sent and the gate stays pending. Try again in a minute." });
    expect(requests).toBe(0);
    expect((await world.stored(gate)).status).toBe("pending");
  });

  it("never claims success when the outcome is unknown", async () => {
    const world = createGateWorld();
    const gate = await world.request("client_email", email);

    const { result } = await world.decide(gate.id, "approve", [lostResponse(), lostResponse(), lostResponse()]);

    expect(result.status).toBe(503);
    expect(describeDecisionResult("approve", result)).toEqual({
      error: "Outcome unknown: AgencyOS could not confirm what happened, and nothing will be retried. See Recent decisions for what to check.",
    });
    expect(decisionChangesQueue(result.status)).toBe(true);
  });

  it("reports a dry run and its recovery", async () => {
    const world = createGateWorld();
    const recorded = await world.request("client_email", { to: "lead@example.test" }, { dryRun: true });
    const unrecorded = await world.request("client_email", { to: "other@example.test" }, { dryRun: true });
    vi.spyOn(world.gates, "completeDryRun").mockRejectedValueOnce(new Error("Database unavailable"));

    const failedFirst = await world.decide(unrecorded.id, "approve");
    const approved = await world.decide(recorded.id, "approve");
    const recovered = await world.decide(unrecorded.id, "recover");

    expect(failedFirst.result.status).toBe(503);
    expect(describeDecisionResult("approve", failedFirst.result)).toEqual({
      error: "Dry run approved, but its receipt was not recorded. Nothing was sent. Recover the dry run under Recent decisions.",
    });
    expect(describeDecisionResult("approve", approved.result)).toEqual({ success: "Dry run recorded. Nothing was sent." });
    expect(describeDecisionResult("recover", recovered.result)).toEqual({ success: "Dry run receipt recorded. Nothing was sent." });
    expect(describeDecisionResult("recover", { status: 503, body: { error: "Dry-run effect requires explicit recovery" } }))
      .toEqual({ error: "Dry run receipt still not recorded. Nothing was sent; try again." });
  });

  it("passes on already decided, not found and access refusals", async () => {
    const world = createGateWorld();
    const gate = await world.request("client_email", email);
    await world.decide(gate.id, "deny");

    const again = await world.decide(gate.id, "approve");
    const missing = await world.decide("no-such-gate", "approve");
    const anonymous = await handleDecidePolicyGate({ session: null, service: world.service,
      gateId: gate.id, body: { decision: "approve" } });
    const client = await handleDecidePolicyGate({
      session: { user: { ...operator.user, role: "client" } }, service: world.service,
      gateId: gate.id, body: { decision: "approve" } });

    expect(describeDecisionResult("approve", again.result)).toEqual({ error: "Policy gate already decided" });
    expect(decisionChangesQueue(again.result.status)).toBe(true);
    expect(describeDecisionResult("approve", missing.result)).toEqual({ error: "Policy gate not found" });
    expect(describeDecisionResult("approve", anonymous)).toEqual({ error: "Unauthorized" });
    expect(describeDecisionResult("approve", client)).toEqual({ error: "Forbidden" });
  });
});
