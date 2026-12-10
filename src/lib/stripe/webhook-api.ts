import type { ProjectRepository } from "@/lib/projects/project-repository";
import type { WebhookEventRepository } from "@/lib/webhooks/webhook-event-repository";
import type { DepositRequestRepository } from "./deposit-request-repository";
import {
  applyCheckoutCompleted,
  isCheckoutPaid,
  type ApplyCheckoutResult,
} from "./deposit-service";
import { StripeWebhookError, type StripeWebhookEvent } from "./stripe-client";
import { constructStripeWebhookEvent } from "./stripe-signature";

// A Checkout Session event is a few kilobytes.
export const STRIPE_WEBHOOK_MAX_BYTES = 1024 * 1024;

export const STRIPE_SIGNATURE_HEADER = "stripe-signature";

export type StripeWebhookRuntime = {
  events: WebhookEventRepository;
  depositRequests: Pick<DepositRequestRepository, "getBySessionId" | "markPaid">;
  projects: Pick<ProjectRepository, "creditDepositByTenantAndId">;
};

type StripeWebhookOutcome = ApplyCheckoutResult["outcome"] | "duplicate" | "ignored";

export type StripeWebhookApiResult =
  | { status: 200; body: { received: true; outcome: StripeWebhookOutcome; message: string } }
  | { status: 400 | 401 | 409 | 413; body: { error: string } };

const MESSAGES: Record<StripeWebhookOutcome, string> = {
  credited: "The Deposit was credited to the Project",
  already_credited: "This Checkout Session was already credited",
  awaiting_payment: "The Checkout Session is not paid yet",
  unknown_session: "AgencyOS has no Deposit request for this Checkout Session",
  mismatch: "The Checkout Session does not match the Deposit AgencyOS requested",
  duplicate: "This Stripe event was already applied",
  ignored: "AgencyOS does not act on this Stripe event type",
};

const acknowledge = (outcome: StripeWebhookOutcome): StripeWebhookApiResult => ({
  status: 200,
  body: { received: true, outcome, message: MESSAGES[outcome] },
});

// ignoreBOM keeps a leading byte-order mark, so the string is the signed bytes.
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

/**
 * Verifies, de-duplicates and applies one Stripe webhook delivery. Storage is
 * reached only for a verified, paid Checkout Session event. A thrown error
 * means the event was not applied; answer 500 so Stripe sends it again.
 */
export const handleStripeWebhook = async ({
  rawBody,
  signature,
  secret,
  now,
  getRuntime,
}: {
  /** The request body exactly as received; Stripe signs these bytes. */
  rawBody: Uint8Array;
  signature: string | null;
  secret: string;
  now?: () => number;
  getRuntime: () => Promise<StripeWebhookRuntime>;
}): Promise<StripeWebhookApiResult> => {
  if (rawBody.byteLength > STRIPE_WEBHOOK_MAX_BYTES) {
    return { status: 413, body: { error: "Webhook payload too large" } };
  }

  let event: StripeWebhookEvent;
  try {
    event = constructStripeWebhookEvent({
      payload: decoder.decode(rawBody),
      signature: signature ?? "",
      secret,
      now,
    });
  } catch (error) {
    if (!(error instanceof StripeWebhookError)) throw error;
    switch (error.reason) {
      case "signature":
        return { status: 401, body: { error: "Invalid webhook signature" } };
      case "malformed_event":
        return { status: 400, body: { error: "Invalid webhook payload" } };
      case "unsupported_event":
        // Acknowledged so Stripe does not retry events AgencyOS ignores.
        return acknowledge("ignored");
      default: {
        const _exhaustive: never = error.reason;
        return _exhaustive;
      }
    }
  }

  const session = event.data.object;
  if (!isCheckoutPaid(session)) {
    return acknowledge("awaiting_payment");
  }

  const runtime = await getRuntime();
  // Stripe signs the whole payload, so the event id is a signed key.
  const key = { provider: "stripe" as const, eventId: event.id };
  const claim = await runtime.events.start(key);
  if (claim.status === "finished") {
    return acknowledge("duplicate");
  }
  if (claim.status === "in_progress") {
    return {
      status: 409,
      body: { error: "This Stripe event is being applied by another delivery" },
    };
  }

  let result: ApplyCheckoutResult;
  try {
    result = await applyCheckoutCompleted(runtime, session);
  } catch (error) {
    // Stripe sends the event again; give the claim up so that delivery can apply it.
    await runtime.events.release(key, claim.claimId).catch(() => undefined);
    throw error;
  }
  if (result.outcome === "unknown_session") {
    // Not recorded as applied, so a resend from the Stripe Dashboard can still
    // credit it once the Deposit request is stored.
    await runtime.events.release(key, claim.claimId);
  } else {
    await runtime.events.finish(key, claim.claimId);
  }
  return acknowledge(result.outcome);
};
