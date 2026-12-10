import { createHmac, randomUUID } from "node:crypto";
import type { DepositRequestCreateRecord } from "../deposit-request-repository";

export const WEBHOOK_SECRET = "whsec_test_placeholder";

type CheckoutEventInput = {
  sessionId: string;
  tenantId: string;
  projectId: string;
  gateId?: string;
  /** Cents, as Stripe sends it. */
  amountTotal: number;
  type?: string;
  eventId?: string;
  currency?: string;
  paymentStatus?: "paid" | "unpaid" | "no_payment_required";
};

/** A Checkout Session event shaped like Stripe's Event and Checkout Session objects. */
export const checkoutEvent = ({
  sessionId,
  tenantId,
  projectId,
  gateId,
  amountTotal,
  type = "checkout.session.completed",
  eventId = `evt_test_${randomUUID().replace(/-/g, "")}`,
  currency = "usd",
  paymentStatus = "paid",
}: CheckoutEventInput) => ({
  id: eventId,
  object: "event",
  api_version: "2026-11-18.endive",
  created: Math.floor(Date.now() / 1_000),
  type,
  livemode: false,
  data: {
    object: {
      id: sessionId,
      object: "checkout.session",
      amount_subtotal: amountTotal,
      amount_total: amountTotal,
      currency,
      livemode: false,
      metadata: { tenantId, projectId, ...(gateId ? { gateId } : {}) },
      mode: "payment",
      payment_status: paymentStatus,
      status: "complete",
      url: null,
    },
  },
});

/** The event a stored Deposit request's session produces once paid. */
export const checkoutEventFor = (
  request: Pick<DepositRequestCreateRecord, "sessionId" | "tenantId" | "projectId" | "gateId" | "amount">,
  overrides: Partial<CheckoutEventInput> = {},
) =>
  checkoutEvent({
    sessionId: request.sessionId,
    tenantId: request.tenantId,
    projectId: request.projectId,
    gateId: request.gateId,
    amountTotal: Math.round(request.amount * 100),
    ...overrides,
  });

/** Stripe's scheme: `t=<seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">`. */
export const signStripeBody = (
  body: string,
  {
    secret = WEBHOOK_SECRET,
    timestamp = Math.floor(Date.now() / 1_000),
  }: { secret?: string; timestamp?: number } = {},
) => ({
  rawBody: new TextEncoder().encode(body),
  signature: `t=${timestamp},v1=${createHmac("sha256", secret)
    .update(`${timestamp}.${body}`)
    .digest("hex")}`,
});

/** A signed delivery of `event`, serialised the way Stripe sends it. */
export const signedDelivery = (event: unknown, options?: Parameters<typeof signStripeBody>[1]) =>
  signStripeBody(JSON.stringify(event, null, 2), options);
