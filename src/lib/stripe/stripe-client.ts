import {
  IntegrationError,
  type IntegrationErrorDetails,
} from "@/lib/integrations/errors";

// The largest amount Stripe documents is 12 digits in the minor unit:
// https://docs.stripe.com/currencies#maximum-charge-amounts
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
