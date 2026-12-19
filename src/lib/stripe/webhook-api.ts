import type { AgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import type { AgentActionLogCreateInput } from "@/lib/agent-action-logs/schemas";
import type { ProjectRepository } from "@/lib/projects/project-repository";
import type { WebhookEventRepository } from "@/lib/webhooks/webhook-event-repository";
import type { DepositRequestRepository } from "./deposit-request-repository";
import {
  applyCheckoutCompleted,
  applyCheckoutFailed,
  applyCheckoutPending,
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
  depositRequests: Pick<
    DepositRequestRepository,
    "getBySessionId" | "markPaid" | "markProcessing" | "markFailed"
  >;
  projects: Pick<ProjectRepository, "creditDepositByTenantAndId">;
  actionLogs: Pick<AgentActionLogRepository, "append">;
};

type StripeWebhookOutcome = ApplyCheckoutResult["outcome"] | "duplicate" | "ignored";

export type StripeWebhookApiResult =
  | { status: 200; body: { received: true; outcome: StripeWebhookOutcome; message: string } }
  | { status: 400 | 401 | 409 | 413; body: { error: string } };

const MESSAGES: Record<StripeWebhookOutcome, string> = {
  credited: "The Deposit was credited to the Project",
  already_credited: "This Checkout Session was already credited",
  awaiting_payment: "The Checkout Session is not paid yet",
  payment_processing: "The Client finished Checkout and the payment is processing",
  payment_failed: "The delayed payment did not go through; nothing was credited",
  already_settled: "The Deposit request was already paid or failed; nothing changed",
  unknown_session: "AgencyOS has no Deposit request for this Checkout Session",
  mismatch: "The Checkout Session does not match the Deposit AgencyOS requested",
  duplicate: "This Stripe event was already applied",
  ignored: "AgencyOS does not act on this Stripe event type",
};

const acknowledge = (outcome: StripeWebhookOutcome): StripeWebhookApiResult => ({
  status: 200,
  body: { received: true, outcome, message: MESSAGES[outcome] },
});

type Application = {
  /** The audit log's name for what the event asks of its Deposit request. */
  toolName: "deposits.credit" | "deposits.markProcessing" | "deposits.markFailed";
  apply: (runtime: StripeWebhookRuntime) => Promise<ApplyCheckoutResult>;
};

// What each event does, or null when it changes nothing and needs no storage:
// https://docs.stripe.com/checkout/fulfillment
const applicationFor = (event: StripeWebhookEvent): Application | null => {
  const session = event.data.object;
  const credit: Application = {
    toolName: "deposits.credit",
    apply: (runtime) => applyCheckoutCompleted(runtime, session),
  };
  switch (event.type) {
    case "checkout.session.completed":
      return isCheckoutPaid(session)
        ? credit
        : {
            toolName: "deposits.markProcessing",
            apply: (runtime) => applyCheckoutPending(runtime, session),
          };
    case "checkout.session.async_payment_succeeded":
      return isCheckoutPaid(session) ? credit : null;
    case "checkout.session.async_payment_failed":
      return {
        toolName: "deposits.markFailed",
        apply: (runtime) => applyCheckoutFailed(runtime, session),
      };
    default: {
      const _exhaustive: never = event.type;
      return _exhaustive;
    }
  }
};

/**
 * The audit entry for an event that credited a Deposit, moved its request, or
 * was refused because its session does not match the request. It is written
 * in the stored request's Tenant and Project, never ones the session names.
 * `already_credited` has one too, so that the resend after a failed append
 * writes the credit's entry. An event that found no request, or found it
 * already settled, has none.
 */
const auditEntryFor = (
  event: StripeWebhookEvent,
  toolName: Application["toolName"],
  result: ApplyCheckoutResult,
): AgentActionLogCreateInput | null => {
  switch (result.outcome) {
    case "awaiting_payment":
    case "unknown_session":
    case "already_settled":
      return null;
    default:
      return {
        tenantId: result.tenantId,
        // The operator who approved the Deposit is named by the gate's own entries.
        agentName: "stripe-webhook",
        toolName,
        input: {
          eventId: event.id,
          eventType: event.type,
          sessionId: event.data.object.id,
          gateId: result.gateId,
        },
        output:
          "depositTotal" in result
            ? { outcome: result.outcome, amount: result.amount, depositTotal: result.depositTotal }
            : { outcome: result.outcome },
        status: result.outcome === "mismatch" ? "error" : "success",
        // Stripe signs the event id; the gate in the input leads to the approval.
        correlationId: `stripe-${event.id}`,
        projectId: result.projectId,
      };
  }
};

// ignoreBOM keeps a leading byte-order mark, so the string is the signed bytes.
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

/**
 * Verifies, de-duplicates and applies one Stripe webhook delivery. Storage is
 * reached only for a verified Checkout Session event that changes a Deposit
 * request. A thrown error means the event was not applied, or its audit entry
 * was not written; answer 500 so Stripe sends it again.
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

  const application = applicationFor(event);
  if (!application) {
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
    result = await application.apply(runtime);
    // An entry that cannot be written fails the delivery too. Nothing is
    // undone: the resend finds the change already made and writes the entry.
    const entry = auditEntryFor(event, application.toolName, result);
    if (entry) await runtime.actionLogs.append(entry);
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
