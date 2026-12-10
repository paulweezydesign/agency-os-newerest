import { createHmac, timingSafeEqual } from "node:crypto";
import {
  StripeClientError,
  StripeWebhookError,
  type StripeCheckoutEventType,
  type StripeWebhookEvent,
} from "./stripe-client";

// Stripe's libraries default to five minutes, and a tolerance of 0 disables the check:
// https://docs.stripe.com/webhooks#verify-manually
export const DEFAULT_STRIPE_TOLERANCE_SECONDS = 300;

const TIMESTAMP = /^\d{1,15}$/;

// An HMAC-SHA256 digest in hex.
const V1_SIGNATURE = /^[0-9a-f]{64}$/;

const MAX_ID_LENGTH = 255;

const EVENT_TYPE = /^[a-z0-9_.]{1,100}$/;

const CHECKOUT_EVENT_TYPES: ReadonlySet<string> = new Set<StripeCheckoutEventType>([
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "checkout.session.async_payment_failed",
]);

const PAYMENT_STATUSES = new Set(["paid", "unpaid", "no_payment_required"]);

export type StripeSignatureFailure =
  | "missing_header"
  | "malformed_header"
  | "signature_mismatch"
  | "timestamp_outside_tolerance";

export type StripeSignatureResult =
  | { valid: true; timestamp: number }
  | { valid: false; failure: StripeSignatureFailure };

export type VerifyStripeSignatureInput = {
  /** The unmodified request body. */
  payload: string | Uint8Array;
  /** The `Stripe-Signature` header. */
  header: string | null | undefined;
  secret: string;
  toleranceSeconds?: number;
  /** Milliseconds since the epoch, like Date.now. */
  now?: () => number;
};

type ParsedHeader = { timestamp: string; signatures: Buffer[] };

/**
 * Keeps the `t` entry and every `v1` entry. Other schemes (`v0`), debug
 * entries (`secret`, `destination`, `payload`) and any unknown entry are not
 * signed and are ignored, in any order: "Your integration must accept unknown
 * entries": https://docs.stripe.com/webhooks#verify-manually
 */
const parseHeader = (header: string): ParsedHeader | null => {
  let timestamp: string | undefined;
  const signatures: Buffer[] = [];

  for (const entry of header.split(",")) {
    const separator = entry.indexOf("=");
    if (separator < 0) continue;
    const key = entry.slice(0, separator).trim();
    const value = entry.slice(separator + 1).trim();

    if (key === "t") {
      if (timestamp !== undefined || !TIMESTAMP.test(value)) return null;
      timestamp = value;
    } else if (key === "v1" && V1_SIGNATURE.test(value)) {
      signatures.push(Buffer.from(value, "hex"));
    }
  }

  return timestamp === undefined || signatures.length === 0
    ? null
    : { timestamp, signatures };
};

/**
 * Stripe's documented scheme: HMAC-SHA256 of `<t>.<raw body>` keyed with the
 * endpoint's signing secret, compared in constant time with each `v1`
 * signature, then the timestamp checked against the tolerance:
 * https://docs.stripe.com/webhooks#verify-manually
 */
export const verifyStripeSignature = ({
  payload,
  header,
  secret,
  toleranceSeconds = DEFAULT_STRIPE_TOLERANCE_SECONDS,
  now = Date.now,
}: VerifyStripeSignatureInput): StripeSignatureResult => {
  if (secret.length === 0) {
    throw new StripeClientError("The Stripe webhook signing secret is empty.");
  }
  if (!Number.isFinite(toleranceSeconds) || toleranceSeconds <= 0) {
    throw new StripeClientError(
      "The Stripe webhook timestamp tolerance must be a positive number of seconds.",
    );
  }
  if (!header) {
    return { valid: false, failure: "missing_header" };
  }

  const parsed = parseHeader(header);
  if (!parsed) {
    return { valid: false, failure: "malformed_header" };
  }

  const expected = createHmac("sha256", secret)
    .update(`${parsed.timestamp}.`)
    .update(payload)
    .digest();
  // Every candidate is compared, so the time taken does not show which one matched.
  const matched = parsed.signatures.reduce(
    (found, signature) => timingSafeEqual(expected, signature) || found,
    false,
  );
  if (!matched) {
    return { valid: false, failure: "signature_mismatch" };
  }

  const timestamp = Number(parsed.timestamp);
  if (Math.abs(now() / 1_000 - timestamp) > toleranceSeconds) {
    return { valid: false, failure: "timestamp_outside_tolerance" };
  }
  return { valid: true, timestamp };
};

const SIGNATURE_MESSAGES: Record<StripeSignatureFailure, string> = {
  missing_header: "The Stripe-Signature header is missing.",
  malformed_header:
    "The Stripe-Signature header has no timestamp or no v1 signature.",
  signature_mismatch:
    "No v1 signature in the Stripe-Signature header matches this payload. Check STRIPE_WEBHOOK_SECRET.",
  timestamp_outside_tolerance:
    "The Stripe-Signature timestamp is outside the allowed tolerance.",
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const readId = (value: unknown, prefix: string): string | undefined =>
  typeof value === "string" &&
  value.startsWith(prefix) &&
  value.length <= MAX_ID_LENGTH
    ? value
    : undefined;

const readNonEmpty = (value: unknown): string | undefined =>
  typeof value === "string" && value.length > 0 ? value : undefined;

const parseJson = (payload: string): unknown => {
  try {
    return JSON.parse(payload);
  } catch {
    return undefined;
  }
};

type CheckoutSessionObject = StripeWebhookEvent["data"]["object"];

const readCheckoutSession = (value: unknown): CheckoutSessionObject | null => {
  if (!isRecord(value) || value.object !== "checkout.session") return null;

  const id = readId(value.id, "cs_");
  const amountTotal = value.amount_total;
  const currency = readNonEmpty(value.currency);
  const paymentStatus = value.payment_status;
  const metadata = value.metadata;
  if (
    id === undefined ||
    typeof amountTotal !== "number" ||
    !Number.isSafeInteger(amountTotal) ||
    amountTotal < 0 ||
    currency === undefined ||
    typeof paymentStatus !== "string" ||
    !PAYMENT_STATUSES.has(paymentStatus) ||
    !isRecord(metadata)
  ) {
    return null;
  }

  const projectId = readNonEmpty(metadata.projectId);
  const tenantId = readNonEmpty(metadata.tenantId);
  const gateId = metadata.gateId;
  if (
    projectId === undefined ||
    tenantId === undefined ||
    (gateId !== undefined && readNonEmpty(gateId) === undefined)
  ) {
    return null;
  }

  return {
    id,
    amount_total: amountTotal,
    currency,
    payment_status: paymentStatus as CheckoutSessionObject["payment_status"],
    metadata: {
      projectId,
      tenantId,
      ...(typeof gateId === "string" ? { gateId } : {}),
    },
  };
};

// A Checkout Session from another integration on the same Stripe account
// (a Payment Link, another app) carries none of AgencyOS's metadata. It is
// acknowledged and ignored: refusing it would make Stripe retry it for days.
const isForeignCheckoutSession = (value: unknown): boolean => {
  if (!isRecord(value) || value.object !== "checkout.session") return false;
  const metadata = value.metadata;
  return (
    !isRecord(metadata) ||
    (metadata.tenantId === undefined && metadata.projectId === undefined)
  );
};

/**
 * Verifies a delivery and returns the Checkout Session event it carries.
 * Throws StripeWebhookError for a bad signature, an unreadable event, or a
 * verified event of a type AgencyOS does not act on.
 */
export const constructStripeWebhookEvent = ({
  payload,
  signature,
  secret,
  toleranceSeconds,
  now,
}: {
  payload: string;
  signature: string;
  secret: string;
  toleranceSeconds?: number;
  now?: () => number;
}): StripeWebhookEvent => {
  const verified = verifyStripeSignature({
    payload,
    header: signature,
    secret,
    toleranceSeconds,
    now,
  });
  if (!verified.valid) {
    throw new StripeWebhookError(
      SIGNATURE_MESSAGES[verified.failure],
      "signature",
    );
  }

  // https://docs.stripe.com/api/events/object
  const event = parseJson(payload);
  const id = isRecord(event) ? readId(event.id, "evt_") : undefined;
  const type = isRecord(event) ? event.type : undefined;
  if (
    !isRecord(event) ||
    id === undefined ||
    typeof type !== "string" ||
    !EVENT_TYPE.test(type)
  ) {
    throw new StripeWebhookError(
      "The Stripe event has no readable id or type.",
      "malformed_event",
    );
  }
  if (!CHECKOUT_EVENT_TYPES.has(type)) {
    throw new StripeWebhookError(
      `AgencyOS does not act on Stripe ${type} events.`,
      "unsupported_event",
      type,
    );
  }

  const object = isRecord(event.data) ? event.data.object : undefined;
  if (isForeignCheckoutSession(object)) {
    throw new StripeWebhookError(
      `AgencyOS did not create this Checkout Session, so it does not act on this ${type} event.`,
      "unsupported_event",
      type,
    );
  }
  const session = readCheckoutSession(object);
  if (!session) {
    throw new StripeWebhookError(
      `The Stripe ${type} event does not carry a Checkout Session with its amount, currency, payment status, tenantId and projectId.`,
      "malformed_event",
      type,
    );
  }

  return {
    id,
    type: type as StripeCheckoutEventType,
    data: { object: session },
  };
};
