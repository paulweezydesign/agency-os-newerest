import { createHmac, timingSafeEqual } from "node:crypto";

// https://linear.app/developers/webhooks#securing-webhooks
export const LINEAR_SIGNATURE_HEADER = "linear-signature";

// "We recommend that you verify it's within a minute of the time your system sees it."
export const LINEAR_WEBHOOK_TOLERANCE_MS = 60_000;

// A hex-encoded HMAC-SHA256 digest is 32 bytes.
const SIGNATURE = /^[0-9a-f]{64}$/i;

export type LinearWebhookVerification =
  | { ok: true; payload: unknown }
  | { ok: false; reason: "signature" | "timestamp" | "body" };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Checks that Linear signed exactly these bytes with the webhook's signing
 * secret, and only then reads them. Freshness comes from `webhookTimestamp`
 * inside the signed body; the `Linear-Timestamp` header is not signed.
 * https://linear.app/developers/webhooks#securing-webhooks
 */
export const verifyLinearWebhook = ({
  rawBody,
  signature,
  secret,
  now = Date.now(),
}: {
  rawBody: Uint8Array;
  signature: string | null;
  secret: string;
  now?: number;
}): LinearWebhookVerification => {
  if (signature === null || !SIGNATURE.test(signature.trim())) {
    return { ok: false, reason: "signature" };
  }
  const expected = createHmac("sha256", secret).update(rawBody).digest();
  if (!timingSafeEqual(expected, Buffer.from(signature.trim(), "hex"))) {
    return { ok: false, reason: "signature" };
  }

  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(rawBody));
  } catch {
    return { ok: false, reason: "body" };
  }

  const sentAt = isRecord(payload) ? payload.webhookTimestamp : undefined;
  if (
    typeof sentAt !== "number" ||
    !Number.isFinite(sentAt) ||
    Math.abs(now - sentAt) > LINEAR_WEBHOOK_TOLERANCE_MS
  ) {
    return { ok: false, reason: "timestamp" };
  }
  return { ok: true, payload };
};
