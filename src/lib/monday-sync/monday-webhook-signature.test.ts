import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { requestEndpoint, verifyMondayWebhookToken } from "./monday-webhook-signature";
import {
  ENDPOINT,
  NOW,
  SIGNING_SECRET,
  signMondayToken,
} from "./testing/monday-webhook-fixtures";

const verify = (
  authorization: string | null,
  { endpoint = ENDPOINT, now = NOW }: { endpoint?: string; now?: number } = {},
) => verifyMondayWebhookToken({ authorization, secret: SIGNING_SECRET, endpoint, now });

const nowSeconds = NOW / 1000;

describe("verifyMondayWebhookToken", () => {
  it("accepts a token signed with the Signing Secret for this endpoint", () => {
    expect(verify(signMondayToken())).toEqual({ ok: true });
    expect(verify(`Bearer ${signMondayToken()}`)).toEqual({ ok: true });
  });

  it.each([null, "", "   ", "Bearer "])("reports a missing token for %j", (authorization) => {
    expect(verify(authorization)).toEqual({ ok: false, reason: "missing" });
  });

  it("refuses a token signed with another secret", () => {
    expect(verify(signMondayToken({}, { secret: "test-other-secret" }))).toEqual({
      ok: false,
      reason: "signature",
    });
  });

  it("refuses a token whose claims were changed after signing", () => {
    const [header, , signature] = signMondayToken().split(".");
    const forged = Buffer.from(
      JSON.stringify({ aud: ENDPOINT, exp: nowSeconds + 3600 }),
    ).toString("base64url");

    expect(verify(`${header}.${forged}.${signature}`)).toEqual({
      ok: false,
      reason: "signature",
    });
  });

  it.each([
    { alg: "none", typ: "JWT" },
    { alg: "HS512", typ: "JWT" },
    { typ: "JWT" },
  ])("refuses a token whose header is %j", (header) => {
    expect(verify(signMondayToken({}, { header }))).toEqual({ ok: false, reason: "signature" });
  });

  it("refuses an unsigned token with alg none", () => {
    const [, payload] = signMondayToken().split(".");
    const header = Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url");

    expect(verify(`${header}.${payload}.`)).toEqual({ ok: false, reason: "signature" });
  });

  it.each([
    { label: "cut short", cut: (signature: string) => signature.slice(0, 22) },
    { label: "made longer", cut: (signature: string) => `${signature}AAAA` },
  ])("refuses a token whose signature was $label", ({ cut }) => {
    const [header, payload, signature] = signMondayToken().split(".") as [string, string, string];

    expect(verify(`${header}.${payload}.${cut(signature)}`)).toEqual({
      ok: false,
      reason: "signature",
    });
  });

  it.each(["not-a-jwt", "a.b", "a.b.c.d", "a.b!.c", `${"x".repeat(10)}..`])(
    "refuses the malformed token %j",
    (token) => {
      expect(verify(token)).toEqual({ ok: false, reason: "signature" });
    },
  );

  it("refuses a signed token whose claims are not a JSON object", () => {
    const header = Buffer.from(JSON.stringify({ alg: "HS256" })).toString("base64url");
    const payload = Buffer.from("[1,2]").toString("base64url");
    const signature = createHmac("sha256", SIGNING_SECRET)
      .update(`${header}.${payload}`)
      .digest("base64url");

    expect(verify(`${header}.${payload}.${signature}`)).toEqual({
      ok: false,
      reason: "signature",
    });
  });

  it("refuses an expired token, allowing for a little clock skew", () => {
    const token = signMondayToken({ iat: nowSeconds - 400, exp: nowSeconds - 100 });
    const justExpired = signMondayToken({ iat: nowSeconds - 320, exp: nowSeconds - 20 });

    expect(verify(token)).toEqual({ ok: false, reason: "expired" });
    expect(verify(justExpired)).toEqual({ ok: true });
  });

  it.each([
    { label: "no exp", claims: { exp: undefined } },
    { label: "a text exp", claims: { exp: String(nowSeconds + 300) } },
    { label: "an iat in the future", claims: { iat: nowSeconds + 120 } },
    { label: "a text iat", claims: { iat: "now" } },
  ])("refuses a token with $label", ({ claims }) => {
    expect(verify(signMondayToken(claims))).toEqual({ ok: false, reason: "expired" });
  });

  it.each([
    "https://agencyos.test/api/webhooks/monday/",
    "https://agencyos.test/api/webhooks/monday?kind=items",
    "http://agencyos.test/api/webhooks/monday",
  ])("accepts the audience %s for this endpoint", (aud) => {
    expect(verify(signMondayToken({ aud }))).toEqual({ ok: true });
  });

  it("accepts a list of audiences that names this endpoint", () => {
    expect(verify(signMondayToken({ aud: ["https://other.test/hook", ENDPOINT] }))).toEqual({
      ok: true,
    });
  });

  it.each([
    { label: "another host", aud: "https://other.test/api/webhooks/monday" },
    { label: "another path", aud: "https://agencyos.test/api/webhooks/linear" },
    { label: "another port", aud: "https://agencyos.test:8443/api/webhooks/monday" },
    { label: "no URL", aud: "agencyos" },
    { label: "no audience", aud: undefined },
  ])("refuses a token for $label", ({ aud }) => {
    expect(verify(signMondayToken({ aud }))).toEqual({ ok: false, reason: "audience" });
  });
});

describe("requestEndpoint", () => {
  // What request.url holds in a route handler under `next start`.
  const listening = "http://localhost:3000/api/webhooks/monday";

  it("takes the host from the Host header and the path from the request URL", () => {
    expect(requestEndpoint(listening, "agencyos.test")).toBe(ENDPOINT);
    expect(requestEndpoint(listening, "agencyos.test:8443")).toBe(
      "https://agencyos.test:8443/api/webhooks/monday",
    );
  });

  it.each([null, "", "agencyos test"])("keeps the request URL for the Host header %j", (host) => {
    expect(requestEndpoint(listening, host)).toBe(listening);
  });

  it("lets a token for the public address through once the Host header names it", () => {
    expect(verify(signMondayToken(), { endpoint: listening })).toEqual({
      ok: false,
      reason: "audience",
    });
    expect(
      verify(signMondayToken(), { endpoint: requestEndpoint(listening, "agencyos.test") }),
    ).toEqual({ ok: true });
  });
});
