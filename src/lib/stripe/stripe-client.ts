import {
  IntegrationError,
  type IntegrationErrorDetails,
} from "@/lib/integrations/errors";

// The most Stripe documents for most card payments in any currency: 12 digits
// in the minor unit (https://docs.stripe.com/currencies#maximum-charge-amounts).
// American Express stops at 9 digits. Non-card methods in USD stop at 8 digits
// ($999,999.99), and Checkout, which chooses the methods it offers by the
// amount, does not offer them above that
// (https://docs.stripe.com/payments/payment-methods/dynamic-payment-methods).
// The PaymentIntent reference still says eight digits for every charge
// (https://docs.stripe.com/api/payment_intents/object), so the largest USD
// session Stripe accepts is a live check.
export const STRIPE_MAX_AMOUNT_CENTS = 999_999_999_999;

export type StripeCheckoutSession = {
  id: string;
  url: string;
  /** Dollars. */
  amount: number;
  currency: string;
  projectId: string;
  tenantId: string;
  status: "open" | "complete";
  /** When the Checkout link stops working (ISO 8601), as Stripe reported it. */
  expiresAt?: string;
};

// https://docs.stripe.com/api/events/types
export type StripeCheckoutEventType =
  | "checkout.session.completed"
  | "checkout.session.async_payment_succeeded"
  | "checkout.session.async_payment_failed";

export type StripeWebhookEvent = {
  id: string;
  type: StripeCheckoutEventType;
  data: {
    object: {
      id: string;
      /** Cents, as Stripe sends it. */
      amount_total: number;
      currency: string;
      payment_status?: "paid" | "unpaid" | "no_payment_required";
      metadata: {
        projectId: string;
        tenantId: string;
        gateId?: string;
      };
    };
  };
};

/**
 * How a Checkout Session AgencyOS asked Stripe to expire has ended, as Stripe
 * reports it: `expired`, so nothing can be paid through it, or `complete`,
 * because the Client had already finished Checkout (the payment may still be
 * processing): https://docs.stripe.com/api/checkout/sessions/object
 */
export type StripeEndedSessionStatus = "expired" | "complete";

export type StripeClient = {
  createCheckoutSession: (input: {
    tenantId: string;
    projectId: string;
    /** Dollars. */
    amount: number;
    currency?: string;
    gateId?: string;
    /**
     * Stripe returns the first result for a repeated key for at least 24
     * hours, so a retry or a second approval cannot create a second session.
     */
    idempotencyKey?: string;
  }) => Promise<StripeCheckoutSession>;
  /**
   * Expires an open Checkout Session. A session that had already expired
   * resolves to `expired`; one the Client had already completed resolves to
   * `complete`, never `expired`. Rejects when Stripe's answers do not say the
   * session has ended: it may still be open.
   */
  expireCheckoutSession: (input: {
    sessionId: string;
    /** Retries with the same key return Stripe's first answer. */
    idempotencyKey: string;
  }) => Promise<StripeEndedSessionStatus>;
};

export type StripeClientErrorDetails = IntegrationErrorDetails & {
  /** Stripe's machine-readable error `code`, for example `api_key_expired`. */
  code?: string;
};

export class StripeClientError extends IntegrationError {
  readonly code?: string;

  constructor(message: string, details: StripeClientErrorDetails = {}) {
    super("stripe", message, details);
    this.name = "StripeClientError";
    this.code = details.code;
  }
}

/**
 * Why a webhook delivery was refused. `signature` means it is not proven to
 * come from Stripe; the other two come with a valid signature.
 */
export type StripeWebhookRejection =
  | "signature"
  | "malformed_event"
  | "unsupported_event";

export class StripeWebhookError extends StripeClientError {
  readonly reason: StripeWebhookRejection;
  /** The event type, once the signature is valid and the type is readable. */
  readonly eventType?: string;

  constructor(
    message: string,
    reason: StripeWebhookRejection,
    eventType?: string,
  ) {
    super(message, { outcome: "not_performed", retryable: false });
    this.name = "StripeWebhookError";
    this.reason = reason;
    this.eventType = eventType;
  }
}
