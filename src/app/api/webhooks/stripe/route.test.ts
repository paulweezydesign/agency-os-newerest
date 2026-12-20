import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createInMemoryAgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import { createInMemoryProjectRepository } from "@/lib/projects/project-repository";
import { createInMemoryDepositRequestRepository } from "@/lib/stripe/deposit-request-repository";
import {
  checkoutEventFor,
  signedDelivery,
  signStripeBody,
  WEBHOOK_SECRET,
} from "@/lib/stripe/testing/stripe-webhook-fixtures";
import { STRIPE_WEBHOOK_MAX_BYTES } from "@/lib/stripe/webhook-api";
import { createInMemoryWebhookEventRepository } from "@/lib/webhooks/webhook-event-repository";

const factories = vi.hoisted(() => ({
  unavailable: new Error("Synthetic storage unavailable"),
  runtime: vi.fn(),
}));
vi.mock("./get-stripe-webhook-runtime", () => ({ getStripeWebhookRuntime: factories.runtime }));

import { POST } from "./route";

const post = (body: BodyInit, headers: Record<string, string>) =>
  new Request("http://localhost/api/webhooks/stripe", {
    method: "POST",
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
    body,
  });

const deposit = {
  tenantId: "tenant-synthetic",
  projectId: "project-synthetic",
  gateId: "gate-synthetic",
  sessionId: "cs_test_synthetic",
  amount: 25,
};

const seededRuntime = async () => {
  const projects = createInMemoryProjectRepository();
  const project = await projects.create({
    tenantId: deposit.tenantId,
    clientId: "client-synthetic",
    name: "Synthetic project",
    budget: 1000,
    timelineStart: "2026-01-01",
    timelineEnd: "2026-02-01",
  });
  const depositRequests = createInMemoryDepositRequestRepository();
  const request = await depositRequests.create({
    ...deposit,
    projectId: project.id,
    sessionId: `cs_test_${randomUUID().replace(/-/g, "")}`,
    url: "https://checkout.stripe.com/c/pay/cs_test_synthetic",
    currency: "usd",
  });
  const runtime = {
    projects,
    depositRequests,
    events: createInMemoryWebhookEventRepository(),
    actionLogs: createInMemoryAgentActionLogRepository(),
  };
  factories.runtime.mockResolvedValue(runtime);
  return {
    request,
    depositTotal: async () =>
      (await projects.getByTenantAndId(deposit.tenantId, project.id))?.depositTotal,
  };
};

beforeEach(() => {
  vi.clearAllMocks();
  factories.runtime.mockImplementation(() => {
    throw factories.unavailable;
  });
});
afterEach(() => vi.unstubAllEnvs());

describe("POST /api/webhooks/stripe", () => {
  it.each(["development", "test", "production"])(
    "answers 503 in %s without reading the body while STRIPE_WEBHOOK_SECRET is not set",
    async (node) => {
      vi.stubEnv("NODE_ENV", node);
      vi.stubEnv("STRIPE_WEBHOOK_SECRET", undefined);
      const { rawBody, signature } = signedDelivery(checkoutEventFor(deposit));
      const request = post(rawBody, { "stripe-signature": signature });
      const reads = [
        vi.spyOn(request, "arrayBuffer"),
        vi.spyOn(request, "text"),
        vi.spyOn(request, "json"),
      ];

      const response = await POST(request);

      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ error: "The Stripe webhook is not configured" });
      for (const read of reads) expect(read).not.toHaveBeenCalled();
      expect(request.bodyUsed).toBe(false);
      expect(factories.runtime).not.toHaveBeenCalled();
    },
  );

  it.each<{ label: string; headers: Record<string, string> }>([
    { label: "a bad signature", headers: { "stripe-signature": `t=1,v1=${"0".repeat(64)}` } },
    { label: "no signature", headers: {} },
  ])("refuses $label with 401 before initialising storage", async ({ headers }) => {
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", WEBHOOK_SECRET);
    const { rawBody } = signedDelivery(checkoutEventFor(deposit));

    const response = await POST(post(rawBody, headers));

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "Invalid webhook signature" });
    expect(factories.runtime).not.toHaveBeenCalled();
  });

  it("refuses a body declared over the size limit without reading it", async () => {
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", WEBHOOK_SECRET);
    const request = post("{}", { "content-length": String(STRIPE_WEBHOOK_MAX_BYTES + 1) });

    const response = await POST(request);

    expect(response.status).toBe(413);
    expect(request.bodyUsed).toBe(false);
    expect(factories.runtime).not.toHaveBeenCalled();
  });

  it("stops reading a body sent without Content-Length once it passes the size limit", async () => {
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", WEBHOOK_SECRET);
    const chunk = new Uint8Array(64 * 1024).fill(0x20);
    const chunks = (2 * STRIPE_WEBHOOK_MAX_BYTES) / chunk.byteLength;
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull: (controller) => {
        if (pulled === chunks) {
          controller.close();
          return;
        }
        pulled += 1;
        controller.enqueue(chunk);
      },
    });
    // Node's fetch needs duplex "half" for a stream body; the DOM typings do not list it.
    const init: RequestInit & { duplex: "half" } = { method: "POST", body, duplex: "half" };

    const response = await POST(new Request("http://localhost/api/webhooks/stripe", init));

    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ error: "Webhook payload too large" });
    expect(pulled).toBeLessThan(chunks / 2 + 3);
    expect(factories.runtime).not.toHaveBeenCalled();
  });

  it("acknowledges an event type AgencyOS does not act on without initialising storage", async () => {
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", WEBHOOK_SECRET);
    const { rawBody, signature } = signedDelivery(
      checkoutEventFor(deposit, { type: "payment_intent.succeeded" }),
    );

    const response = await POST(post(rawBody, { "stripe-signature": signature }));

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ received: true, outcome: "ignored" });
    expect(factories.runtime).not.toHaveBeenCalled();
  });

  it("refuses a signed event without its Checkout Session details with 400 before initialising storage", async () => {
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", WEBHOOK_SECRET);
    const { rawBody, signature } = signStripeBody(
      JSON.stringify({ id: "evt_test_synthetic", type: "checkout.session.completed", data: {} }),
    );

    const response = await POST(post(rawBody, { "stripe-signature": signature }));

    expect(response.status).toBe(400);
    expect(factories.runtime).not.toHaveBeenCalled();
  });

  it("verifies the bytes it received and credits the Deposit once over three deliveries", async () => {
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", WEBHOOK_SECRET);
    const { request, depositTotal } = await seededRuntime();
    // Signed as sent, with spacing: a re-serialised parsed body would not verify.
    const { rawBody, signature } = signedDelivery(checkoutEventFor(request));

    const outcomes = [];
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const response = await POST(post(rawBody, { "stripe-signature": signature }));
      expect(response.status).toBe(200);
      outcomes.push(((await response.json()) as { outcome: string }).outcome);
    }

    expect(outcomes).toEqual(["credited", "duplicate", "duplicate"]);
    expect(await depositTotal()).toBe(25);
  });

  it("does not hide a storage failure for a verified event", async () => {
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", WEBHOOK_SECRET);
    const { rawBody, signature } = signedDelivery(checkoutEventFor(deposit));

    await expect(POST(post(rawBody, { "stripe-signature": signature }))).rejects.toBe(
      factories.unavailable,
    );
    expect(factories.runtime).toHaveBeenCalledTimes(1);
  });
});
