import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { StripeClientError, StripeWebhookError } from "./stripe-client";
import {
  constructStripeWebhookEvent,
  verifyStripeSignature,
} from "./stripe-signature";

const SECRET = "whsec_placeholder";
const SIGNED_AT = 1_798_765_432;
const now = () => SIGNED_AT * 1_000;

const sign = (payload: string, timestamp = SIGNED_AT, secret = SECRET) =>
  createHmac("sha256", secret).update(`${timestamp}.${payload}`).digest("hex");

const header = (payload: string, timestamp = SIGNED_AT, secret = SECRET) =>
  `t=${timestamp},v1=${sign(payload, timestamp, secret)}`;

// The Checkout Session part follows the session object of the Create a
// Checkout Session example, as it reads once paid.
const completedEvent = {
  id: "evt_1NG8Du2eZvKYlo2CUI79vXWy",
  object: "event",
  api_version: "2026-11-18.endive",
  created: 1_798_765_430,
  type: "checkout.session.completed",
  livemode: false,
  data: {
    object: {
      id: "cs_test_a11YYufWQzNY63zpQ6QSNRQhkUpVph4WRmzW0zWJO2znZKdVujZ0N0S22u",
      object: "checkout.session",
      amount_subtotal: 125050,
      amount_total: 125050,
      currency: "usd",
      livemode: false,
      metadata: { tenantId: "tenant-1", projectId: "project-1", gateId: "gate-1" },
      mode: "payment",
      payment_status: "paid",
      status: "complete",
      url: null,
    },
  },
};

const construct = (payload: string, signature = header(payload)) =>
  constructStripeWebhookEvent({ payload, signature, secret: SECRET, now });

const captureWebhookError = (run: () => unknown): StripeWebhookError => {
  try {
    run();
  } catch (error) {
    if (error instanceof StripeWebhookError) return error;
    throw error;
  }
  throw new Error("Expected the webhook event to be refused");
};

describe("verifyStripeSignature", () => {
  const payload = '{"id":"evt_test_vector","object":"event"}';

  it("matches an HMAC-SHA256 computed independently of this code", () => {
    // Computed with Python's hmac module over "1798765432." + payload.
    const signature = "81a41ac2701ad5cd92059a6ccdeee78fea708832357e27e7fb2946dc9af10de0";

    expect(
      verifyStripeSignature({ payload, header: `t=${SIGNED_AT},v1=${signature}`, secret: SECRET, now }),
    ).toEqual({ valid: true, timestamp: SIGNED_AT });
  });

  it("verifies the raw bytes as well as a string", () => {
    expect(
      verifyStripeSignature({ payload: new TextEncoder().encode(payload), header: header(payload), secret: SECRET, now }),
    ).toEqual({ valid: true, timestamp: SIGNED_AT });
  });

  it("accepts any matching v1 among several and ignores v0 and debug entries in any order", () => {
    const value = [
      "payload=a25aefc6",
      `v0=${sign(payload, SIGNED_AT, "whsec_other")}`,
      `v1=${sign(payload, SIGNED_AT, "whsec_rolled")}`,
      `t=${SIGNED_AT}`,
      "secret=whsec_****PzVt",
      `v1=${sign(payload)}`,
      "destination=we_placeholder",
    ].join(",");

    expect(verifyStripeSignature({ payload, header: value, secret: SECRET, now })).toEqual({
      valid: true,
      timestamp: SIGNED_AT,
    });
  });

  it("ignores entries it does not know, even ones without a key or a value", () => {
    const value = `flag,=x,t=${SIGNED_AT},v2=future,v1=${sign(payload)}`;

    expect(verifyStripeSignature({ payload, header: value, secret: SECRET, now })).toEqual({
      valid: true,
      timestamp: SIGNED_AT,
    });
  });

  it("refuses a signature made with another secret", () => {
    expect(
      verifyStripeSignature({ payload, header: header(payload, SIGNED_AT, "whsec_wrong"), secret: SECRET, now }),
    ).toEqual({ valid: false, failure: "signature_mismatch" });
  });

  it("refuses an altered payload", () => {
    expect(
      verifyStripeSignature({ payload: `${payload} `, header: header(payload), secret: SECRET, now }),
    ).toEqual({ valid: false, failure: "signature_mismatch" });
  });

  it("refuses a valid v0 signature, which is not a live scheme", () => {
    expect(
      verifyStripeSignature({ payload, header: `t=${SIGNED_AT},v0=${sign(payload)},v1=${"0".repeat(64)}`, secret: SECRET, now }),
    ).toEqual({ valid: false, failure: "signature_mismatch" });
  });

  it("refuses a timestamp older or newer than the tolerance", () => {
    const stale = SIGNED_AT - 301;
    expect(
      verifyStripeSignature({ payload, header: header(payload, stale), secret: SECRET, now }),
    ).toEqual({ valid: false, failure: "timestamp_outside_tolerance" });

    const ahead = SIGNED_AT + 301;
    expect(
      verifyStripeSignature({ payload, header: header(payload, ahead), secret: SECRET, now }),
    ).toEqual({ valid: false, failure: "timestamp_outside_tolerance" });

    expect(
      verifyStripeSignature({ payload, header: header(payload, SIGNED_AT - 300), secret: SECRET, now }),
    ).toMatchObject({ valid: true });
  });

  it("uses a caller's tolerance", () => {
    const old = SIGNED_AT - 600;
    expect(
      verifyStripeSignature({ payload, header: header(payload, old), secret: SECRET, now, toleranceSeconds: 900 }),
    ).toMatchObject({ valid: true });
  });

  it("refuses a missing header", () => {
    for (const value of [undefined, null, ""]) {
      expect(verifyStripeSignature({ payload, header: value, secret: SECRET, now })).toEqual({
        valid: false,
        failure: "missing_header",
      });
    }
  });

  it.each([
    { label: "no timestamp", value: `v1=${sign(payload)}` },
    { label: "no v1 signature", value: `t=${SIGNED_AT},v0=${sign(payload)}` },
    { label: "a v1 that is not a hex digest", value: `t=${SIGNED_AT},v1=not-a-signature` },
    { label: "a timestamp that is not a number", value: `t=soon,v1=${sign(payload)}` },
    { label: "two timestamps", value: `t=${SIGNED_AT},t=${SIGNED_AT + 1},v1=${sign(payload)}` },
    { label: "a fixture-style plain secret", value: "whsec_test" },
  ])("refuses a header with $label as malformed", ({ value }) => {
    expect(verifyStripeSignature({ payload, header: value, secret: SECRET, now })).toEqual({
      valid: false,
      failure: "malformed_header",
    });
  });

  it("refuses to run with an empty secret or a tolerance of 0", () => {
    expect(() => verifyStripeSignature({ payload, header: header(payload), secret: "", now })).toThrow(
      StripeClientError,
    );
    expect(() =>
      verifyStripeSignature({ payload, header: header(payload), secret: SECRET, now, toleranceSeconds: 0 }),
    ).toThrow("The Stripe webhook timestamp tolerance must be a positive number of seconds.");
  });
});

describe("constructStripeWebhookEvent", () => {
  it("returns the verified Checkout Session event", () => {
    const payload = JSON.stringify(completedEvent);

    expect(construct(payload)).toEqual({
      id: "evt_1NG8Du2eZvKYlo2CUI79vXWy",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_test_a11YYufWQzNY63zpQ6QSNRQhkUpVph4WRmzW0zWJO2znZKdVujZ0N0S22u",
          amount_total: 125050,
          currency: "usd",
          payment_status: "paid",
          metadata: { tenantId: "tenant-1", projectId: "project-1", gateId: "gate-1" },
        },
      },
    });
  });

  it("returns a delayed payment that succeeded", () => {
    const payload = JSON.stringify({ ...completedEvent, type: "checkout.session.async_payment_succeeded" });

    expect(construct(payload).type).toBe("checkout.session.async_payment_succeeded");
  });

  it("returns a delayed payment that failed, with its unpaid Checkout Session", () => {
    // Its data.object is a Checkout Session: https://docs.stripe.com/api/events/types
    const failed = {
      ...completedEvent,
      type: "checkout.session.async_payment_failed",
      data: { object: { ...completedEvent.data.object, payment_status: "unpaid" } },
    };

    const event = construct(JSON.stringify(failed));

    expect(event.type).toBe("checkout.session.async_payment_failed");
    expect(event.data.object.payment_status).toBe("unpaid");
  });

  it("refuses a bad signature before reading the payload", () => {
    const error = captureWebhookError(() => construct("not json", header("not json", SIGNED_AT, "whsec_wrong")));

    expect(error).toMatchObject({
      reason: "signature",
      eventType: undefined,
      message: "No v1 signature in the Stripe-Signature header matches this payload. Check STRIPE_WEBHOOK_SECRET.",
    });
    expect(error.message).not.toContain(SECRET);
  });

  it("refuses a stale delivery", () => {
    const payload = JSON.stringify(completedEvent);
    const error = captureWebhookError(() => construct(payload, header(payload, SIGNED_AT - 3_600)));

    expect(error).toMatchObject({ reason: "signature" });
    expect(error.message).toBe("The Stripe-Signature timestamp is outside the allowed tolerance.");
  });

  it("names a verified event type AgencyOS does not act on", () => {
    const payload = JSON.stringify({ ...completedEvent, type: "checkout.session.expired" });
    const error = captureWebhookError(() => construct(payload));

    expect(error).toMatchObject({
      reason: "unsupported_event",
      eventType: "checkout.session.expired",
      message: "AgencyOS does not act on Stripe checkout.session.expired events.",
    });
  });

  it.each([
    { label: "a payload that is not JSON", payload: "not json" },
    { label: "an event without an id", payload: JSON.stringify({ ...completedEvent, id: undefined }) },
    { label: "an event type that is not a word", payload: JSON.stringify({ ...completedEvent, type: "<script>" }) },
  ])("refuses $label as malformed", ({ payload }) => {
    const error = captureWebhookError(() => construct(payload));

    expect(error).toMatchObject({ reason: "malformed_event", eventType: undefined });
  });

  const session = completedEvent.data.object;
  it.each([
    { label: "a missing session", object: undefined },
    { label: "another object", object: { ...session, object: "payment_intent" } },
    { label: "a missing amount", object: { ...session, amount_total: null } },
    { label: "a fractional amount", object: { ...session, amount_total: 12.5 } },
    { label: "an unknown payment status", object: { ...session, payment_status: "pending" } },
    { label: "no tenantId", object: { ...session, metadata: { projectId: "project-1" } } },
    { label: "an empty projectId", object: { ...session, metadata: { tenantId: "tenant-1", projectId: "" } } },
    { label: "a gateId that is not a string", object: { ...session, metadata: { ...session.metadata, gateId: 7 } } },
  ])("refuses a Checkout Session event with $label", ({ object }) => {
    const payload = JSON.stringify({ ...completedEvent, data: { object } });
    const error = captureWebhookError(() => construct(payload));

    expect(error).toMatchObject({
      reason: "malformed_event",
      eventType: "checkout.session.completed",
    });
  });

  it.each([
    { label: "no metadata", object: { ...session, metadata: undefined } },
    { label: "empty metadata", object: { ...session, metadata: {} } },
    { label: "another integration's metadata", object: { ...session, metadata: { order: "1042" } } },
  ])("ignores a Checkout Session with $label, which AgencyOS did not create", ({ object }) => {
    const payload = JSON.stringify({ ...completedEvent, data: { object } });
    const error = captureWebhookError(() => construct(payload));

    expect(error).toMatchObject({
      reason: "unsupported_event",
      eventType: "checkout.session.completed",
    });
  });

  it("is a StripeClientError, so existing webhook handling still refuses it", () => {
    const error = captureWebhookError(() => construct("{}", "bad"));

    expect(error).toBeInstanceOf(StripeClientError);
    expect(error).toMatchObject({ service: "stripe", outcome: "not_performed" });
  });
});
