import { createHmac, randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getAgentActionLogModel } from "@/lib/agent-action-logs/agent-action-log-model";
import { createInMemoryAgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import { createMongooseAgentActionLogRepository } from "@/lib/agent-action-logs/mongoose-agent-action-log-repository";
import { createMongooseProjectRepository } from "@/lib/projects/mongoose-project-repository";
import { getProjectModel } from "@/lib/projects/project-model";
import { createInMemoryProjectRepository } from "@/lib/projects/project-repository";
import { ProjectNotFoundError } from "@/lib/projects/project-service";
import { createMongooseWebhookEventRepository } from "@/lib/webhooks/mongoose-webhook-event-repository";
import { getWebhookEventModel } from "@/lib/webhooks/webhook-event-model";
import { createInMemoryWebhookEventRepository } from "@/lib/webhooks/webhook-event-repository";
import { getDepositRequestModel } from "./deposit-request-model";
import { createMongooseDepositRequestRepository } from "./deposit-request-mongoose-repository";
import { createInMemoryDepositRequestRepository } from "./deposit-request-repository";
import {
  checkoutEventFor,
  signedDelivery,
  signStripeBody,
  WEBHOOK_SECRET,
} from "./testing/stripe-webhook-fixtures";
import { handleStripeWebhook, STRIPE_WEBHOOK_MAX_BYTES, type StripeWebhookRuntime } from "./webhook-api";

const CLAIM_TIMEOUT_MS = 60_000;

const setup = async () => {
  let clock = new Date("2026-12-10T09:00:00.000Z");
  const projects = createInMemoryProjectRepository();
  const depositRequests = createInMemoryDepositRequestRepository();
  const events = createInMemoryWebhookEventRepository({
    now: () => clock,
    claimTimeoutMs: CLAIM_TIMEOUT_MS,
  });
  const actionLogs = createInMemoryAgentActionLogRepository();
  const runtime: StripeWebhookRuntime = { events, depositRequests, projects, actionLogs };
  const getRuntime = vi.fn(async () => runtime);

  const project = await projects.create({
    tenantId: "tenant-a",
    clientId: "client-a",
    name: "Website redesign",
    budget: 25000,
    timelineStart: "2026-09-01",
    timelineEnd: "2026-12-01",
  });
  const sessionId = `cs_test_${randomUUID().replace(/-/g, "")}`;
  const request = await depositRequests.create({
    tenantId: "tenant-a",
    projectId: project.id,
    gateId: "gate-a",
    sessionId,
    url: `https://checkout.stripe.com/c/pay/${sessionId}`,
    amount: 1250.5,
    currency: "usd",
  });

  const deliver = (event: unknown, signature?: string) => {
    const signed = signedDelivery(event);
    return handleStripeWebhook({
      rawBody: signed.rawBody,
      signature: signature ?? signed.signature,
      secret: WEBHOOK_SECRET,
      getRuntime,
    });
  };
  const depositTotal = async () =>
    (await projects.getByTenantAndId("tenant-a", project.id))?.depositTotal;
  // Oldest first, as the webhook appended them.
  const auditEntries = async (tenantId = "tenant-a") =>
    (await actionLogs.listPage({ tenantId, limit: 100 })).entries.reverse();

  return {
    projects,
    depositRequests,
    events,
    actionLogs,
    runtime,
    getRuntime,
    project,
    request,
    deliver,
    depositTotal,
    auditEntries,
    advance: (ms: number) => {
      clock = new Date(clock.getTime() + ms);
    },
  };
};

describe("handleStripeWebhook", () => {
  it("credits the amount AgencyOS recorded and marks the Deposit request paid", async () => {
    const { deliver, request, depositRequests, depositTotal, events } = await setup();
    const event = checkoutEventFor(request);

    const result = await deliver(event);

    expect(result).toEqual({
      status: 200,
      body: { received: true, outcome: "credited", message: expect.any(String) },
    });
    expect(await depositTotal()).toBe(1250.5);
    expect((await depositRequests.getBySessionId(request.sessionId))?.status).toBe("paid");
    expect(await events.get({ provider: "stripe", eventId: event.id })).toMatchObject({
      status: "finished",
    });
  });

  it("credits the Project once when the same paid event is delivered three times", async () => {
    const { deliver, request, depositTotal } = await setup();
    const event = checkoutEventFor(request);

    const outcomes = [];
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const result = await deliver(event);
      expect(result.status).toBe(200);
      outcomes.push(result.status === 200 ? result.body.outcome : undefined);
    }

    expect(outcomes).toEqual(["credited", "duplicate", "duplicate"]);
    expect(await depositTotal()).toBe(1250.5);
  });

  it("credits the Project once when two deliveries of the same event race", async () => {
    const { deliver, request, depositTotal } = await setup();
    const event = checkoutEventFor(request);

    const results = await Promise.all([deliver(event), deliver(event)]);

    expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
    expect(await depositTotal()).toBe(1250.5);
  });

  it("credits the Project once when completed and async_payment_succeeded race for one session", async () => {
    const { deliver, request, depositTotal } = await setup();

    const results = await Promise.all([
      deliver(checkoutEventFor(request)),
      deliver(checkoutEventFor(request, { type: "checkout.session.async_payment_succeeded" })),
      deliver(checkoutEventFor(request)),
    ]);

    const outcomes = results.map((result) => (result.status === 200 ? result.body.outcome : result.status));
    expect(outcomes.filter((outcome) => outcome === "credited")).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome === "already_credited")).toHaveLength(2);
    expect(await depositTotal()).toBe(1250.5);
  });

  it("marks a delayed payment processing, then credits it once on async_payment_succeeded", async () => {
    const { deliver, request, depositRequests, depositTotal } = await setup();
    const completed = checkoutEventFor(request, { paymentStatus: "unpaid" });

    expect(await deliver(completed)).toMatchObject({
      status: 200,
      body: { outcome: "payment_processing" },
    });
    expect(await deliver(completed)).toMatchObject({ status: 200, body: { outcome: "duplicate" } });
    expect((await depositRequests.getBySessionId(request.sessionId))?.status).toBe("processing");
    expect(await depositTotal()).toBe(0);

    const succeeded = checkoutEventFor(request, {
      type: "checkout.session.async_payment_succeeded",
    });
    expect(await deliver(succeeded)).toMatchObject({ status: 200, body: { outcome: "credited" } });
    expect(await deliver(succeeded)).toMatchObject({ status: 200, body: { outcome: "duplicate" } });
    expect((await depositRequests.getBySessionId(request.sessionId))?.status).toBe("paid");
    expect(await depositTotal()).toBe(1250.5);
  });

  it("marks a processing delayed payment failed on async_payment_failed, and credits nothing", async () => {
    const { deliver, request, depositRequests, depositTotal } = await setup();
    await deliver(checkoutEventFor(request, { paymentStatus: "unpaid" }));
    const failed = checkoutEventFor(request, {
      type: "checkout.session.async_payment_failed",
      paymentStatus: "unpaid",
    });

    expect(await deliver(failed)).toMatchObject({ status: 200, body: { outcome: "payment_failed" } });
    expect(await deliver(failed)).toMatchObject({ status: 200, body: { outcome: "duplicate" } });
    expect((await depositRequests.getBySessionId(request.sessionId))?.status).toBe("failed");
    expect(await depositTotal()).toBe(0);

    // A completed event delivered late does not bring the request back.
    expect(await deliver(checkoutEventFor(request, { paymentStatus: "unpaid" }))).toMatchObject({
      status: 200,
      body: { outcome: "already_settled" },
    });
    expect((await depositRequests.getBySessionId(request.sessionId))?.status).toBe("failed");
  });

  it("marks a failed delayed payment paid and credits it once when Stripe then confirms it", async () => {
    const { deliver, request, depositRequests, depositTotal } = await setup();
    const succeeded = checkoutEventFor(request, {
      type: "checkout.session.async_payment_succeeded",
    });

    const outcomes = [];
    for (const event of [
      checkoutEventFor(request, { paymentStatus: "unpaid" }),
      checkoutEventFor(request, { type: "checkout.session.async_payment_failed", paymentStatus: "unpaid" }),
      succeeded,
      succeeded,
      checkoutEventFor(request),
    ]) {
      const result = await deliver(event);
      outcomes.push(result.status === 200 ? result.body.outcome : result.status);
    }

    expect(outcomes).toEqual([
      "payment_processing",
      "payment_failed",
      "credited",
      "duplicate",
      "already_credited",
    ]);
    expect((await depositRequests.getBySessionId(request.sessionId))?.status).toBe("paid");
    expect(await depositTotal()).toBe(1250.5);
  });

  it("marks a failed Deposit request paid when a paid completed event arrives after the failure", async () => {
    const { deliver, request, depositRequests, depositTotal } = await setup();

    expect(
      await deliver(
        checkoutEventFor(request, { type: "checkout.session.async_payment_failed", paymentStatus: "unpaid" }),
      ),
    ).toMatchObject({ status: 200, body: { outcome: "payment_failed" } });
    expect((await depositRequests.getBySessionId(request.sessionId))?.status).toBe("failed");

    expect(await deliver(checkoutEventFor(request))).toMatchObject({
      status: 200,
      body: { outcome: "credited" },
    });
    expect((await depositRequests.getBySessionId(request.sessionId))?.status).toBe("paid");
    expect(await depositTotal()).toBe(1250.5);
  });

  it("does not fail a Deposit request that is already paid", async () => {
    const { deliver, request, depositRequests, depositTotal } = await setup();
    await deliver(checkoutEventFor(request));

    const failed = checkoutEventFor(request, {
      type: "checkout.session.async_payment_failed",
      paymentStatus: "unpaid",
    });
    expect(await deliver(failed)).toMatchObject({ status: 200, body: { outcome: "already_settled" } });
    expect((await depositRequests.getBySessionId(request.sessionId))?.status).toBe("paid");
    expect(await depositTotal()).toBe(1250.5);
  });

  it("changes no Deposit request whose session does not match the unpaid or failed event", async () => {
    const { deliver, request, depositRequests } = await setup();

    for (const type of ["checkout.session.completed", "checkout.session.async_payment_failed"]) {
      const event = checkoutEventFor(request, { type, paymentStatus: "unpaid", amountTotal: 1 });
      expect(await deliver(event)).toMatchObject({ status: 200, body: { outcome: "mismatch" } });
    }
    expect((await depositRequests.getBySessionId(request.sessionId))?.status).toBe("open");
  });

  it("releases the claim of an unpaid or failed event for a session AgencyOS has not stored", async () => {
    const { deliver, request, events } = await setup();
    const unstored = { ...request, sessionId: `cs_test_${randomUUID().replace(/-/g, "")}` };
    const event = checkoutEventFor(unstored, {
      type: "checkout.session.async_payment_failed",
      paymentStatus: "unpaid",
    });

    expect(await deliver(event)).toMatchObject({ status: 200, body: { outcome: "unknown_session" } });
    expect(await events.get({ provider: "stripe", eventId: event.id })).toBeNull();
  });

  it("acknowledges an unpaid async_payment_succeeded without reaching storage", async () => {
    const { deliver, request, getRuntime } = await setup();
    const event = checkoutEventFor(request, {
      type: "checkout.session.async_payment_succeeded",
      paymentStatus: "unpaid",
    });

    expect(await deliver(event)).toMatchObject({ status: 200, body: { outcome: "awaiting_payment" } });
    expect(getRuntime).not.toHaveBeenCalled();
  });

  it("changes nothing for a session AgencyOS did not create", async () => {
    const { deliver, project, depositTotal, depositRequests, events } = await setup();
    const unknown = {
      sessionId: `cs_test_${randomUUID().replace(/-/g, "")}`,
      tenantId: "tenant-a",
      projectId: project.id,
      gateId: "gate-b",
      amount: 300,
    };
    const event = checkoutEventFor(unknown);

    expect(await deliver(event)).toMatchObject({
      status: 200,
      body: { outcome: "unknown_session" },
    });
    expect(await depositTotal()).toBe(0);
    expect(await events.get({ provider: "stripe", eventId: event.id })).toBeNull();

    // Once the Deposit request is stored, a resend of the same event credits it.
    await depositRequests.create({
      ...unknown,
      url: `https://checkout.stripe.com/c/pay/${unknown.sessionId}`,
      currency: "usd",
    });
    expect(await deliver(event)).toMatchObject({ status: 200, body: { outcome: "credited" } });
    expect(await depositTotal()).toBe(300);
  });

  it.each([
    { label: "an amount other than the one requested", overrides: { amountTotal: 999_999 } },
    { label: "another currency", overrides: { currency: "eur" } },
    { label: "another Tenant in the metadata", overrides: { tenantId: "tenant-b" } },
    { label: "another Project in the metadata", overrides: { projectId: "project-b" } },
    { label: "another gate in the metadata", overrides: { gateId: "gate-b" } },
    {
      label: "no payment required and nothing charged",
      overrides: { paymentStatus: "no_payment_required" as const, amountTotal: 0 },
    },
  ])("credits nothing for $label", async ({ overrides }) => {
    const { deliver, request, depositRequests, depositTotal } = await setup();

    expect(await deliver(checkoutEventFor(request, overrides))).toMatchObject({
      status: 200,
      body: { outcome: "mismatch" },
    });
    expect(await depositTotal()).toBe(0);
    expect((await depositRequests.getBySessionId(request.sessionId))?.status).toBe("open");
  });

  it("credits a paid session again only after the first delivery released its claim", async () => {
    const { deliver, request, runtime, depositRequests, depositTotal, events } = await setup();
    const event = checkoutEventFor(request);
    const failure = new Error("Synthetic storage unavailable");
    const credit = vi
      .spyOn(runtime.projects, "creditDepositByTenantAndId")
      .mockRejectedValueOnce(failure);

    await expect(deliver(event)).rejects.toBe(failure);
    // markPaid went through before the credit failed; the next delivery still credits.
    expect((await depositRequests.getBySessionId(request.sessionId))?.status).toBe("paid");
    expect(await events.get({ provider: "stripe", eventId: event.id })).toBeNull();
    expect(await depositTotal()).toBe(0);

    expect(await deliver(event)).toMatchObject({ status: 200, body: { outcome: "credited" } });
    expect(credit).toHaveBeenCalledTimes(2);
    expect(await depositTotal()).toBe(1250.5);
  });

  it("does not acknowledge a paid session whose Project is not in the Deposit request's Tenant", async () => {
    const { deliver, project, depositRequests, depositTotal, events } = await setup();
    const sessionId = `cs_test_${randomUUID().replace(/-/g, "")}`;
    const request = await depositRequests.create({
      tenantId: "tenant-b",
      projectId: project.id,
      gateId: "gate-b",
      sessionId,
      url: `https://checkout.stripe.com/c/pay/${sessionId}`,
      amount: 300,
      currency: "usd",
    });
    const event = checkoutEventFor(request);

    await expect(deliver(event)).rejects.toBeInstanceOf(ProjectNotFoundError);
    // Released rather than finished, so Stripe's next delivery is applied instead of acknowledged.
    expect(await events.get({ provider: "stripe", eventId: event.id })).toBeNull();
    expect(await depositTotal()).toBe(0);
  });

  it("credits once when the process stops between markPaid and the credit and the event is applied again", async () => {
    const { deliver, request, runtime, depositTotal, advance } = await setup();
    const event = checkoutEventFor(request);
    // The first delivery never gets past the credit, as if the process died there.
    vi.spyOn(runtime.projects, "creditDepositByTenantAndId").mockReturnValueOnce(
      new Promise(() => undefined),
    );
    void deliver(event);
    await vi.waitFor(() =>
      expect(runtime.projects.creditDepositByTenantAndId).toHaveBeenCalledTimes(1),
    );

    expect((await deliver(event)).status).toBe(409);
    advance(CLAIM_TIMEOUT_MS);

    expect(await deliver(event)).toMatchObject({ status: 200, body: { outcome: "credited" } });
    expect(await deliver(event)).toMatchObject({ status: 200, body: { outcome: "duplicate" } });
    expect(await depositTotal()).toBe(1250.5);
  });

  it("answers already_credited for a second event of a credited session", async () => {
    const { deliver, request, runtime, depositTotal } = await setup();
    const credit = vi.spyOn(runtime.projects, "creditDepositByTenantAndId");

    await deliver(checkoutEventFor(request));
    const second = await deliver(
      checkoutEventFor(request, { type: "checkout.session.async_payment_succeeded" }),
    );

    expect(second).toMatchObject({ status: 200, body: { outcome: "already_credited" } });
    expect(credit).toHaveBeenCalledTimes(2);
    expect(await depositTotal()).toBe(1250.5);
  });

  it("accepts any matching v1 entry among several, and ignores unknown entries", async () => {
    const { request, getRuntime, depositTotal } = await setup();
    const body = JSON.stringify(checkoutEventFor(request));
    const timestamp = Math.floor(Date.now() / 1_000);
    const signed = signStripeBody(body, { timestamp });
    const valid = signed.signature.split(",v1=")[1];
    const header = [
      "secret=debug",
      `v1=${"0".repeat(64)}`,
      `t=${timestamp}`,
      `v0=${"1".repeat(64)}`,
      `v1=${valid}`,
      "destination=we_test",
    ].join(",");

    const result = await handleStripeWebhook({
      rawBody: signed.rawBody,
      signature: header,
      secret: WEBHOOK_SECRET,
      getRuntime,
    });

    expect(result).toMatchObject({ status: 200, body: { outcome: "credited" } });
    expect(await depositTotal()).toBe(1250.5);
  });

  describe("refuses invalid deliveries before initialising storage", () => {
    it.each([
      { label: "no signature", signature: null },
      { label: "an empty signature", signature: "" },
      { label: "a signature over other bytes", signature: signStripeBody("{}").signature },
      {
        label: "a signature made with another secret",
        signature: signStripeBody("{}", { secret: "whsec_other_placeholder" }).signature,
      },
    ])("answers 401 for $label", async ({ signature }) => {
      const { request, getRuntime, depositTotal } = await setup();
      const { rawBody } = signedDelivery(checkoutEventFor(request));

      const result = await handleStripeWebhook({
        rawBody,
        signature,
        secret: WEBHOOK_SECRET,
        getRuntime,
      });

      expect(result).toEqual({ status: 401, body: { error: "Invalid webhook signature" } });
      expect(getRuntime).not.toHaveBeenCalled();
      expect(await depositTotal()).toBe(0);
    });

    it("answers 401 for a delivery signed outside the tolerance", async () => {
      const { request, getRuntime } = await setup();
      const signedAt = Math.floor(Date.now() / 1_000);
      const { rawBody, signature } = signedDelivery(checkoutEventFor(request), {
        timestamp: signedAt,
      });

      const result = await handleStripeWebhook({
        rawBody,
        signature,
        secret: WEBHOOK_SECRET,
        now: () => (signedAt + 301) * 1_000,
        getRuntime,
      });

      expect(result.status).toBe(401);
      expect(getRuntime).not.toHaveBeenCalled();
    });

    it("answers 401 when the signed bytes are not valid UTF-8", async () => {
      const { getRuntime } = await setup();
      const timestamp = Math.floor(Date.now() / 1_000);
      const rawBody = new Uint8Array([0x7b, 0xff, 0x7d]);
      const signature = `t=${timestamp},v1=${createHmac("sha256", WEBHOOK_SECRET)
        .update(`${timestamp}.`)
        .update(rawBody)
        .digest("hex")}`;

      const result = await handleStripeWebhook({
        rawBody,
        signature,
        secret: WEBHOOK_SECRET,
        getRuntime,
      });

      expect(result.status).toBe(401);
      expect(getRuntime).not.toHaveBeenCalled();
    });

    it("answers 400 for a signed event without the Checkout Session AgencyOS needs", async () => {
      const { request, getRuntime } = await setup();
      const event = checkoutEventFor(request);
      const { projectId: _projectId, ...withoutProject } = event.data.object.metadata;

      const result = await handleStripeWebhook({
        ...signedDelivery({ ...event, data: { object: { ...event.data.object, metadata: withoutProject } } }),
        secret: WEBHOOK_SECRET,
        getRuntime,
      });

      expect(result).toEqual({ status: 400, body: { error: "Invalid webhook payload" } });
      expect(getRuntime).not.toHaveBeenCalled();
    });

    it("acknowledges and ignores a Checkout Session another integration created", async () => {
      const { request, getRuntime } = await setup();
      const event = checkoutEventFor(request);
      const { metadata: _metadata, ...withoutMetadata } = event.data.object;

      const result = await handleStripeWebhook({
        ...signedDelivery({ ...event, data: { object: withoutMetadata } }),
        secret: WEBHOOK_SECRET,
        getRuntime,
      });

      expect(result).toMatchObject({ status: 200, body: { received: true, outcome: "ignored" } });
      expect(getRuntime).not.toHaveBeenCalled();
    });

    it("answers 400 for a signed body that is not JSON", async () => {
      const { getRuntime } = await setup();

      const result = await handleStripeWebhook({
        ...signStripeBody("not json"),
        secret: WEBHOOK_SECRET,
        getRuntime,
      });

      expect(result.status).toBe(400);
      expect(getRuntime).not.toHaveBeenCalled();
    });

    it("acknowledges an event type AgencyOS does not act on with 200", async () => {
      const { request, getRuntime } = await setup();

      const result = await handleStripeWebhook({
        ...signedDelivery(checkoutEventFor(request, { type: "checkout.session.expired" })),
        secret: WEBHOOK_SECRET,
        getRuntime,
      });

      expect(result).toMatchObject({ status: 200, body: { received: true, outcome: "ignored" } });
      expect(getRuntime).not.toHaveBeenCalled();
    });

    it("answers 413 for a body over the size limit", async () => {
      const { getRuntime } = await setup();

      const result = await handleStripeWebhook({
        rawBody: new Uint8Array(STRIPE_WEBHOOK_MAX_BYTES + 1),
        signature: "t=1,v1=00",
        secret: WEBHOOK_SECRET,
        getRuntime,
      });

      expect(result.status).toBe(413);
      expect(getRuntime).not.toHaveBeenCalled();
    });
  });

  it("does not hide a storage failure for a verified event", async () => {
    const { request } = await setup();
    const failure = new Error("Synthetic storage unavailable");

    await expect(
      handleStripeWebhook({
        ...signedDelivery(checkoutEventFor(request)),
        secret: WEBHOOK_SECRET,
        getRuntime: async () => {
          throw failure;
        },
      }),
    ).rejects.toBe(failure);
  });

  describe("audit entries", () => {
    it("records a credited Deposit as the Stripe webhook, under the event's correlation id", async () => {
      const { deliver, request, project, auditEntries } = await setup();
      const event = checkoutEventFor(request);

      expect(await deliver(event)).toMatchObject({ status: 200, body: { outcome: "credited" } });

      expect(await auditEntries()).toEqual([
        {
          id: expect.any(String),
          tenantId: "tenant-a",
          agentName: "stripe-webhook",
          toolName: "deposits.credit",
          input: {
            eventId: event.id,
            eventType: "checkout.session.completed",
            sessionId: request.sessionId,
            gateId: "gate-a",
          },
          output: { outcome: "credited", amount: 1250.5, depositTotal: 1250.5 },
          status: "success",
          correlationId: `stripe-${event.id}`,
          projectId: project.id,
          timestamp: expect.any(String),
        },
      ]);
    });

    it("writes one entry when the same paid event is delivered three times", async () => {
      const { deliver, request, auditEntries } = await setup();
      const event = checkoutEventFor(request);

      const outcomes = [];
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const result = await deliver(event);
        outcomes.push(result.status === 200 ? result.body.outcome : result.status);
      }

      expect(outcomes).toEqual(["credited", "duplicate", "duplicate"]);
      expect((await auditEntries()).map(({ toolName, output }) => ({ toolName, output }))).toEqual([
        {
          toolName: "deposits.credit",
          output: { outcome: "credited", amount: 1250.5, depositTotal: 1250.5 },
        },
      ]);
    });

    it("records a delayed payment as deposits.markProcessing and its failure as deposits.markFailed", async () => {
      const { deliver, request, project, auditEntries } = await setup();
      const completed = checkoutEventFor(request, { paymentStatus: "unpaid" });
      const failed = checkoutEventFor(request, {
        type: "checkout.session.async_payment_failed",
        paymentStatus: "unpaid",
      });

      await deliver(completed);
      await deliver(failed);

      const scope = {
        tenantId: "tenant-a",
        projectId: project.id,
        agentName: "stripe-webhook",
        status: "success",
      };
      expect(await auditEntries()).toEqual([
        expect.objectContaining({
          ...scope,
          toolName: "deposits.markProcessing",
          input: {
            eventId: completed.id,
            eventType: "checkout.session.completed",
            sessionId: request.sessionId,
            gateId: "gate-a",
          },
          output: { outcome: "payment_processing" },
          correlationId: `stripe-${completed.id}`,
        }),
        expect.objectContaining({
          ...scope,
          toolName: "deposits.markFailed",
          input: {
            eventId: failed.id,
            eventType: "checkout.session.async_payment_failed",
            sessionId: request.sessionId,
            gateId: "gate-a",
          },
          output: { outcome: "payment_failed" },
          correlationId: `stripe-${failed.id}`,
        }),
      ]);
    });

    it("records a delayed payment Stripe confirms later as a credit of the request's amount", async () => {
      const { deliver, request, project, projects, auditEntries } = await setup();
      // An earlier Deposit, so the Project's total is not this request's amount.
      await projects.creditDepositByTenantAndId("tenant-a", project.id, {
        sessionId: "cs_test_earlier",
        amount: 300,
      });
      const succeeded = checkoutEventFor(request, {
        type: "checkout.session.async_payment_succeeded",
      });

      await deliver(checkoutEventFor(request, { paymentStatus: "unpaid" }));
      expect(await deliver(succeeded)).toMatchObject({ status: 200, body: { outcome: "credited" } });

      expect(await auditEntries()).toEqual([
        expect.objectContaining({ toolName: "deposits.markProcessing" }),
        expect.objectContaining({
          tenantId: "tenant-a",
          projectId: project.id,
          agentName: "stripe-webhook",
          toolName: "deposits.credit",
          input: {
            eventId: succeeded.id,
            eventType: "checkout.session.async_payment_succeeded",
            sessionId: request.sessionId,
            gateId: "gate-a",
          },
          output: { outcome: "credited", amount: 1250.5, depositTotal: 1550.5 },
          status: "success",
          correlationId: `stripe-${succeeded.id}`,
        }),
      ]);
    });

    it("records a mismatched session as one error entry in the Deposit request's Tenant and Project, not the session's", async () => {
      const { deliver, request, project, auditEntries } = await setup();
      const event = checkoutEventFor(request, {
        tenantId: "tenant-b",
        projectId: "project-b",
        gateId: "gate-b",
      });

      expect(await deliver(event)).toMatchObject({ status: 200, body: { outcome: "mismatch" } });

      expect(await auditEntries("tenant-b")).toEqual([]);
      expect(await auditEntries()).toEqual([
        expect.objectContaining({
          tenantId: "tenant-a",
          projectId: project.id,
          agentName: "stripe-webhook",
          toolName: "deposits.credit",
          input: {
            eventId: event.id,
            eventType: "checkout.session.completed",
            sessionId: request.sessionId,
            gateId: "gate-a",
          },
          output: { outcome: "mismatch" },
          status: "error",
          correlationId: `stripe-${event.id}`,
        }),
      ]);
    });

    it("names what an unpaid or failed event asked for when its session does not match", async () => {
      const { deliver, request, auditEntries } = await setup();

      for (const type of ["checkout.session.completed", "checkout.session.async_payment_failed"]) {
        await deliver(checkoutEventFor(request, { type, paymentStatus: "unpaid", amountTotal: 1 }));
      }

      expect(
        (await auditEntries()).map(({ toolName, status, output }) => ({ toolName, status, output })),
      ).toEqual([
        { toolName: "deposits.markProcessing", status: "error", output: { outcome: "mismatch" } },
        { toolName: "deposits.markFailed", status: "error", output: { outcome: "mismatch" } },
      ]);
    });

    it("writes no entry for a delivery that changes nothing or names no stored Deposit request", async () => {
      const { deliver, request, actionLogs } = await setup();
      const paid = checkoutEventFor(request);
      await deliver(paid);
      const append = vi.spyOn(actionLogs, "append");

      const outcomes = [];
      for (const event of [
        paid,
        checkoutEventFor(request, { type: "checkout.session.async_payment_failed", paymentStatus: "unpaid" }),
        checkoutEventFor({ ...request, sessionId: `cs_test_${randomUUID().replace(/-/g, "")}` }),
        checkoutEventFor(request, { type: "checkout.session.async_payment_succeeded", paymentStatus: "unpaid" }),
        checkoutEventFor(request, { type: "checkout.session.expired" }),
      ]) {
        const result = await deliver(event);
        outcomes.push(result.status === 200 ? result.body.outcome : result.status);
      }

      expect(outcomes).toEqual([
        "duplicate",
        "already_settled",
        "unknown_session",
        "awaiting_payment",
        "ignored",
      ]);
      expect(append).not.toHaveBeenCalled();
    });

    it("fails a delivery whose entry cannot be written, and the resend writes it without crediting again", async () => {
      const { deliver, request, actionLogs, events, depositTotal, auditEntries } = await setup();
      const event = checkoutEventFor(request);
      const failure = new Error("Synthetic audit log unavailable");
      vi.spyOn(actionLogs, "append").mockRejectedValueOnce(failure);

      await expect(deliver(event)).rejects.toBe(failure);
      // The credit stands, and the claim is given up so that Stripe's resend is applied.
      expect(await depositTotal()).toBe(1250.5);
      expect(await events.get({ provider: "stripe", eventId: event.id })).toBeNull();
      expect(await auditEntries()).toEqual([]);

      expect(await deliver(event)).toMatchObject({ status: 200, body: { outcome: "already_credited" } });
      expect(await deliver(event)).toMatchObject({ status: 200, body: { outcome: "duplicate" } });
      expect(await depositTotal()).toBe(1250.5);
      expect(await auditEntries()).toEqual([
        expect.objectContaining({
          toolName: "deposits.credit",
          status: "success",
          correlationId: `stripe-${event.id}`,
          output: { outcome: "already_credited", amount: 1250.5, depositTotal: 1250.5 },
        }),
      ]);
    });
  });
});

const mongoUri = process.env.MONGODB_TEST_URI;
// Explicit opt-in; never connect to a production or remote database from this suite.
const mongoEnabled =
  !!mongoUri &&
  /^mongodb:\/\/(127\.0\.0\.1|localhost):\d+\/[^?]*test[^?]*(\?|$)/.test(mongoUri);
const runId = randomUUID().replace(/-/g, "");
const mongoTenantId = `stripe-webhook-test-${runId}`;
const eventPrefix = `evt_test_${runId}_`;

describe.skipIf(!mongoEnabled)("handleStripeWebhook with MongoDB (opt-in)", () => {
  beforeAll(async () => {
    await mongoose.connect(mongoUri!);
  });
  afterAll(async () => {
    await getProjectModel().deleteMany({ tenantId: mongoTenantId });
    await getDepositRequestModel().deleteMany({ tenantId: mongoTenantId });
    await getAgentActionLogModel().deleteMany({ tenantId: mongoTenantId });
    await getWebhookEventModel().deleteMany({
      provider: "stripe",
      eventId: { $regex: `^${eventPrefix}` },
    });
    await mongoose.disconnect();
  });

  const mongoSetup = async () => {
    const projects = createMongooseProjectRepository();
    const depositRequests = createMongooseDepositRequestRepository();
    const actionLogs = createMongooseAgentActionLogRepository();
    const runtime: StripeWebhookRuntime = {
      projects,
      depositRequests,
      events: createMongooseWebhookEventRepository(),
      actionLogs,
    };
    const project = await projects.create({
      tenantId: mongoTenantId,
      clientId: "client-a",
      name: "Website redesign",
      budget: 25000,
      timelineStart: "2026-09-01",
      timelineEnd: "2026-12-01",
    });
    const sessionId = `cs_test_${randomUUID().replace(/-/g, "")}`;
    const request = await depositRequests.create({
      tenantId: mongoTenantId,
      projectId: project.id,
      gateId: `gate-${randomUUID()}`,
      sessionId,
      url: `https://checkout.stripe.com/c/pay/${sessionId}`,
      amount: 1250.5,
      currency: "usd",
    });
    const deliver = (event: unknown) =>
      handleStripeWebhook({
        ...signedDelivery(event),
        secret: WEBHOOK_SECRET,
        getRuntime: async () => runtime,
      });
    const newEventId = () => `${eventPrefix}${randomUUID().replace(/-/g, "")}`;
    const depositTotal = async () =>
      (await projects.getByTenantAndId(mongoTenantId, project.id))?.depositTotal;
    return { request, deliver, newEventId, depositTotal, depositRequests, actionLogs };
  };

  it("credits the Project once when the same paid event is delivered three times", async () => {
    const { request, deliver, newEventId, depositTotal, actionLogs } = await mongoSetup();
    const event = checkoutEventFor(request, { eventId: newEventId() });

    const outcomes = [];
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const result = await deliver(event);
      outcomes.push(result.status === 200 ? result.body.outcome : result.status);
    }

    expect(outcomes).toEqual(["credited", "duplicate", "duplicate"]);
    expect(await depositTotal()).toBe(1250.5);
    expect(await actionLogs.listByCorrelationId(mongoTenantId, `stripe-${event.id}`)).toEqual([
      expect.objectContaining({
        agentName: "stripe-webhook",
        toolName: "deposits.credit",
        status: "success",
        projectId: request.projectId,
        input: {
          eventId: event.id,
          eventType: "checkout.session.completed",
          sessionId: request.sessionId,
          gateId: request.gateId,
        },
        output: { outcome: "credited", amount: 1250.5, depositTotal: 1250.5 },
      }),
    ]);
  });

  it("writes the entry on the resend after it could not be written, without crediting again", async () => {
    const { request, deliver, newEventId, depositTotal, actionLogs } = await mongoSetup();
    const event = checkoutEventFor(request, { eventId: newEventId() });
    const failure = new Error("Synthetic audit log unavailable");
    vi.spyOn(actionLogs, "append").mockRejectedValueOnce(failure);

    await expect(deliver(event)).rejects.toBe(failure);
    expect(await deliver(event)).toMatchObject({ status: 200, body: { outcome: "already_credited" } });

    expect(await depositTotal()).toBe(1250.5);
    expect(await actionLogs.listByCorrelationId(mongoTenantId, `stripe-${event.id}`)).toEqual([
      expect.objectContaining({
        toolName: "deposits.credit",
        status: "success",
        output: { outcome: "already_credited", amount: 1250.5, depositTotal: 1250.5 },
      }),
    ]);
  });

  it("credits the Project once when deliveries of two events for one session race", async () => {
    const { request, deliver, newEventId, depositTotal, depositRequests } = await mongoSetup();
    const completed = checkoutEventFor(request, { eventId: newEventId() });
    const succeeded = checkoutEventFor(request, {
      eventId: newEventId(),
      type: "checkout.session.async_payment_succeeded",
    });

    const results = await Promise.all([
      deliver(completed),
      deliver(succeeded),
      deliver(completed),
      deliver(succeeded),
    ]);

    const outcomes = results.map((result) => (result.status === 200 ? result.body.outcome : result.status));
    expect(outcomes.filter((outcome) => outcome === "credited")).toHaveLength(1);
    expect(await depositTotal()).toBe(1250.5);
    expect((await depositRequests.getBySessionId(request.sessionId))?.status).toBe("paid");
  });

  it("marks a delayed payment processing once, then failed once, when deliveries race", async () => {
    const { request, deliver, newEventId, depositTotal, depositRequests } = await mongoSetup();
    const completed = checkoutEventFor(request, { eventId: newEventId(), paymentStatus: "unpaid" });

    // With a real database the second delivery can arrive while the first holds
    // the ledger claim (409) or after it finished (duplicate); either way the
    // Deposit request is marked processing exactly once.
    const pending = await Promise.all([deliver(completed), deliver(completed)]);
    const outcomes = pending.map((result) => (result.status === 200 ? result.body.outcome : result.status));
    expect(outcomes.filter((outcome) => outcome === "payment_processing")).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome !== "payment_processing")).toEqual([
      expect.toBeOneOf([409, "duplicate"]),
    ]);
    expect((await depositRequests.getBySessionId(request.sessionId))?.status).toBe("processing");

    const failed = checkoutEventFor(request, {
      eventId: newEventId(),
      type: "checkout.session.async_payment_failed",
      paymentStatus: "unpaid",
    });
    expect(await deliver(failed)).toMatchObject({ status: 200, body: { outcome: "payment_failed" } });
    expect((await depositRequests.getBySessionId(request.sessionId))?.status).toBe("failed");
    expect(await depositTotal()).toBe(0);
  });

  it("marks a failed delayed payment paid and credits it once when Stripe then confirms it", async () => {
    const { request, deliver, newEventId, depositTotal, depositRequests } = await mongoSetup();
    const succeeded = checkoutEventFor(request, {
      eventId: newEventId(),
      type: "checkout.session.async_payment_succeeded",
    });

    const outcomes = [];
    for (const event of [
      checkoutEventFor(request, { eventId: newEventId(), paymentStatus: "unpaid" }),
      checkoutEventFor(request, {
        eventId: newEventId(),
        type: "checkout.session.async_payment_failed",
        paymentStatus: "unpaid",
      }),
      succeeded,
      succeeded,
      checkoutEventFor(request, { eventId: newEventId() }),
    ]) {
      const result = await deliver(event);
      outcomes.push(result.status === 200 ? result.body.outcome : result.status);
    }

    expect(outcomes).toEqual([
      "payment_processing",
      "payment_failed",
      "credited",
      "duplicate",
      "already_credited",
    ]);
    expect((await depositRequests.getBySessionId(request.sessionId))?.status).toBe("paid");
    expect(await depositTotal()).toBe(1250.5);
  });

  it("changes nothing for a session AgencyOS did not create", async () => {
    const { request, deliver, newEventId, depositTotal } = await mongoSetup();
    const event = checkoutEventFor(
      { ...request, sessionId: `cs_test_${randomUUID().replace(/-/g, "")}` },
      { eventId: newEventId() },
    );

    expect(await deliver(event)).toMatchObject({ status: 200, body: { outcome: "unknown_session" } });
    expect(await depositTotal()).toBe(0);
  });
});
