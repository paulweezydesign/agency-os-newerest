import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  LINEAR_WEBHOOK_TOLERANCE_MS,
  verifyLinearWebhook,
} from "./linear-webhook-signature";
import {
  issueUpdatePayload,
  NOW,
  signedDelivery,
  signLinearBody,
  WEBHOOK_SECRET,
} from "./testing/linear-webhook-fixtures";

const verify = (
  delivery: { rawBody: Uint8Array; signature: string | null },
  now = NOW,
) => verifyLinearWebhook({ ...delivery, secret: WEBHOOK_SECRET, now });

describe("verifyLinearWebhook", () => {
  it("accepts a body signed with the webhook secret and returns it parsed", () => {
    const payload = issueUpdatePayload();

    expect(verify(signedDelivery(payload))).toEqual({ ok: true, payload });
  });

  it("checks the exact bytes, so whitespace Linear sent still verifies", () => {
    const body = `{ "webhookTimestamp" : ${NOW},\n "type": "Issue" }`;

    expect(verify(signLinearBody(body))).toEqual({
      ok: true,
      payload: { webhookTimestamp: NOW, type: "Issue" },
    });
  });

  it("accepts an upper-case hex signature", () => {
    const delivery = signedDelivery(issueUpdatePayload());

    expect(
      verify({ ...delivery, signature: delivery.signature.toUpperCase() }).ok,
    ).toBe(true);
  });

  it.each([
    ["missing", null],
    ["empty", ""],
    ["not hex", "z".repeat(64)],
    ["too short", "ab".repeat(16)],
    ["too long", "ab".repeat(33)],
  ])("refuses a %s signature", (_label, signature) => {
    const delivery = signedDelivery(issueUpdatePayload());

    expect(verify({ ...delivery, signature })).toEqual({ ok: false, reason: "signature" });
  });

  it("refuses a body signed with another secret", () => {
    expect(
      verify(signedDelivery(issueUpdatePayload(), "another-test-secret")),
    ).toEqual({ ok: false, reason: "signature" });
  });

  it("refuses a body changed after it was signed", () => {
    const { signature } = signedDelivery(issueUpdatePayload());
    const tampered = new TextEncoder().encode(
      JSON.stringify(issueUpdatePayload({ title: "Changed" })),
    );

    expect(verify({ rawBody: tampered, signature })).toEqual({
      ok: false,
      reason: "signature",
    });
  });

  it.each([
    ["a minute old", NOW - LINEAR_WEBHOOK_TOLERANCE_MS, true],
    ["a minute ahead", NOW + LINEAR_WEBHOOK_TOLERANCE_MS, true],
    ["older than a minute", NOW - LINEAR_WEBHOOK_TOLERANCE_MS - 1, false],
    ["more than a minute ahead", NOW + LINEAR_WEBHOOK_TOLERANCE_MS + 1, false],
  ])("treats a webhookTimestamp %s as fresh: %s", (_label, webhookTimestamp, fresh) => {
    const result = verify(signedDelivery(issueUpdatePayload({ webhookTimestamp })));

    expect(result.ok ? true : result.reason).toBe(fresh ? true : "timestamp");
  });

  it.each([
    ["missing", `{"type":"Issue"}`],
    ["a string", `{"webhookTimestamp":"${NOW}"}`],
    ["not a finite number", `{"webhookTimestamp":1e400}`],
    ["not in an object", `[${NOW}]`],
  ])("refuses a signed body whose webhookTimestamp is %s", (_label, body) => {
    expect(verify(signLinearBody(body))).toEqual({ ok: false, reason: "timestamp" });
  });

  it("refuses a correctly signed body that is not JSON", () => {
    expect(verify(signLinearBody("not json"))).toEqual({ ok: false, reason: "body" });
  });

  it("refuses a correctly signed body that is not UTF-8", () => {
    const rawBody = new Uint8Array([0x7b, 0xff, 0x7d]);
    const signature = createHmac("sha256", WEBHOOK_SECRET).update(rawBody).digest("hex");

    expect(verify({ rawBody, signature })).toEqual({ ok: false, reason: "body" });
  });
});
