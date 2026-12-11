import { afterEach, describe, expect, it, vi } from "vitest";
import { IntegrationNotConfiguredError } from "@/lib/integrations/errors";
import {
  createScriptedFetch,
  type ScriptedStep,
} from "@/lib/integrations/testing/scripted-fetch";
import { getStripeClient } from "./get-stripe-client";
import { StripeClientError } from "./stripe-client";
import {
  createStripeHttpClient,
  verifyStripeConnection,
} from "./stripe-http-client";

const KEY = "sk_test_placeholder";
const APP_URL = "https://agencyos.example.test";
const config = { STRIPE_SECRET_KEY: KEY, AGENCYOS_APP_URL: APP_URL };

const deposit = {
  tenantId: "tenant-1",
  projectId: "project-1",
  amount: 1250.5,
  gateId: "gate-1",
  idempotencyKey: "policy-gate/gate-1",
};

const SESSION_URL =
  "https://checkout.stripe.com/c/pay/cs_test_a11YYufWQzNY63zpQ6QSNRQhkUpVph4WRmzW0zWJO2znZKdVujZ0N0S22u#fidkdWxOYHwnPyd1blpxYHZxWjA0SDdPUW5JbmFMck1wMmx9N2BLZjFEfGRUNWhqTmJ%2FM2F8bUA2SDRySkFdUV81T1BSV0YxcWJcTUJcYW5rSzN3dzBLPUE0TzRKTTxzNFBjPWZEX1NKSkxpNTVjRjN8VHE0YicpJ2N3amhWYHdzYHcnP3F3cGApJ2lkfGpwcVF8dWAnPyd2bGtiaWBabHFgaCcpJ2BrZGdpYFVpZGZgbWppYWB3dic%2FcXdwYHgl";

// The "Response" example of Create a Checkout Session, with this deposit's amount and metadata.
const sessionBody = {
  id: "cs_test_a11YYufWQzNY63zpQ6QSNRQhkUpVph4WRmzW0zWJO2znZKdVujZ0N0S22u",
  object: "checkout.session",
  after_expiration: null,
  allow_promotion_codes: null,
  amount_subtotal: 125050,
  amount_total: 125050,
  automatic_tax: { enabled: false, liability: null, status: null },
  billing_address_collection: null,
  cancel_url: `${APP_URL}/pay/cancelled`,
  client_reference_id: null,
  created: 1679600215,
  currency: "usd",
  customer: null,
  customer_creation: "if_required",
  expires_at: 1679686615,
  livemode: false,
  metadata: { tenantId: "tenant-1", projectId: "project-1", gateId: "gate-1" },
  mode: "payment",
  payment_intent: null,
  payment_method_types: ["card"],
  payment_status: "unpaid",
  status: "open",
  success_url: `${APP_URL}/pay/thank-you`,
  ui_mode: "hosted_page",
  url: SESSION_URL,
};

// The "Response" example of Retrieve account, with a dashboard display name.
const accountBody = {
  id: "acct_1Nv0FGQ9RKHgCVdK",
  object: "account",
  business_profile: { name: null, url: null },
  charges_enabled: false,
  country: "US",
  default_currency: "usd",
  email: "jenny.rosen@example.com",
  settings: { dashboard: { display_name: "Synthetic Studio", timezone: "Etc/UTC" } },
  type: "none",
};

const stripeError = (type: string, message: string, code?: string) => ({
  error: { type, message, ...(code === undefined ? {} : { code }) },
});

const setup = (steps: ScriptedStep[], overrides: Partial<typeof config> = {}) => {
  const scripted = createScriptedFetch(steps);
  const waits: number[] = [];
  const deps = {
    fetch: scripted.fetch,
    sleep: async (ms: number) => {
      waits.push(ms);
    },
  };
  const values = { ...config, ...overrides };
  return {
    scripted,
    waits,
    deps,
    values,
    stripe: createStripeHttpClient(values, deps),
  };
};

const capture = async (promise: Promise<unknown>): Promise<StripeClientError> => {
  try {
    await promise;
  } catch (error) {
    if (error instanceof StripeClientError) return error;
    throw error;
  }
  throw new Error("Expected the Stripe call to fail");
};

const expectedForm =
  "mode=payment" +
  "&line_items%5B0%5D%5Bprice_data%5D%5Bcurrency%5D=usd" +
  "&line_items%5B0%5D%5Bprice_data%5D%5Bproduct_data%5D%5Bname%5D=Deposit" +
  "&line_items%5B0%5D%5Bprice_data%5D%5Bunit_amount%5D=125050" +
  "&line_items%5B0%5D%5Bquantity%5D=1" +
  "&success_url=https%3A%2F%2Fagencyos.example.test%2Fpay%2Fthank-you" +
  "&cancel_url=https%3A%2F%2Fagencyos.example.test%2Fpay%2Fcancelled" +
  "&metadata%5BtenantId%5D=tenant-1" +
  "&metadata%5BprojectId%5D=project-1" +
  "&metadata%5BgateId%5D=gate-1";

describe("Stripe HTTP client createCheckoutSession", () => {
  it("posts a form-encoded one-off payment session with the key as a bearer token", async () => {
    const { scripted, stripe } = setup([{ status: 200, json: sessionBody }]);

    await stripe.createCheckoutSession(deposit);

    expect(scripted.requests).toEqual([
      {
        url: "https://api.stripe.com/v1/checkout/sessions",
        method: "POST",
        headers: {
          authorization: `Bearer ${KEY}`,
          "content-type": "application/x-www-form-urlencoded",
          "idempotency-key": "policy-gate/gate-1",
          "stripe-version": "2026-11-18.endive",
        },
        body: expectedForm,
        json: undefined,
      },
    ]);
    expect(Object.fromEntries(new URLSearchParams(scripted.requests[0]!.body))).toEqual({
      mode: "payment",
      "line_items[0][price_data][currency]": "usd",
      "line_items[0][price_data][product_data][name]": "Deposit",
      "line_items[0][price_data][unit_amount]": "125050",
      "line_items[0][quantity]": "1",
      // Public pages: no Project, session or other identifier in the URL.
      success_url: `${APP_URL}/pay/thank-you`,
      cancel_url: `${APP_URL}/pay/cancelled`,
      "metadata[tenantId]": "tenant-1",
      "metadata[projectId]": "project-1",
      "metadata[gateId]": "gate-1",
    });
  });

  it("returns the session with the amount back in dollars and Stripe's expiry", async () => {
    const { stripe } = setup([{ status: 200, json: sessionBody }]);

    await expect(stripe.createCheckoutSession(deposit)).resolves.toEqual({
      id: sessionBody.id,
      url: SESSION_URL,
      amount: 1250.5,
      currency: "usd",
      projectId: "project-1",
      tenantId: "tenant-1",
      status: "open",
      expiresAt: "2023-03-24T19:36:55.000Z",
    });
  });

  it.each([
    { label: "no expires_at", expiresAt: undefined },
    { label: "an expires_at that is not epoch seconds", expiresAt: "tomorrow" },
    { label: "an expires_at beyond any date", expiresAt: Number.MAX_SAFE_INTEGER },
  ])("returns a session with $label without an expiry rather than failing it", async ({ expiresAt }) => {
    const { stripe } = setup([{ status: 200, json: { ...sessionBody, expires_at: expiresAt } }]);

    const session = await stripe.createCheckoutSession(deposit);

    expect(session).toMatchObject({ id: sessionBody.id, status: "open" });
    expect(session).not.toHaveProperty("expiresAt");
  });

  it("leaves out the idempotency key and gate when none is given", async () => {
    const { scripted, stripe } = setup([{ status: 200, json: sessionBody }]);

    await stripe.createCheckoutSession({ tenantId: "tenant-1", projectId: "project-1", amount: 19.99 });

    const [request] = scripted.requests;
    expect(request?.headers).not.toHaveProperty("idempotency-key");
    const form = new URLSearchParams(request?.body);
    expect(form.get("line_items[0][price_data][unit_amount]")).toBe("1999");
    expect(form.has("metadata[gateId]")).toBe(false);
  });

  it("builds the public return URLs under the app URL's path, whatever the Project id", async () => {
    const { scripted, stripe } = setup([{ status: 200, json: sessionBody }], {
      AGENCYOS_APP_URL: "https://agencyos.example.test/studio/",
    });

    await stripe.createCheckoutSession({ ...deposit, projectId: ".." });

    const form = new URLSearchParams(scripted.requests[0]?.body);
    expect(form.get("success_url")).toBe("https://agencyos.example.test/studio/pay/thank-you");
    expect(form.get("cancel_url")).toBe("https://agencyos.example.test/studio/pay/cancelled");
    expect(form.get("metadata[projectId]")).toBe("..");
  });

  it("sends a large whole-cent amount exactly, where dollars times 100 is inexact", async () => {
    const { scripted, stripe } = setup([{ status: 200, json: sessionBody }]);

    await stripe.createCheckoutSession({ ...deposit, amount: 9_000_000_000.37 });

    expect(new URLSearchParams(scripted.requests[0]?.body).get("line_items[0][price_data][unit_amount]")).toBe(
      "900000000037",
    );
  });

  it("accepts USD in any letter case", async () => {
    const { scripted, stripe } = setup([{ status: 200, json: sessionBody }]);

    await stripe.createCheckoutSession({ ...deposit, currency: "USD" });

    expect(new URLSearchParams(scripted.requests[0]?.body).get("line_items[0][price_data][currency]")).toBe("usd");
  });

  it.each([
    { label: "another currency", input: { ...deposit, currency: "eur" }, message: "Deposits are collected in USD only. Request the Deposit in US dollars." },
    { label: "a zero amount", input: { ...deposit, amount: 0 }, message: "The Deposit amount must be a positive number of dollars in whole cents." },
    { label: "a negative amount", input: { ...deposit, amount: -5 }, message: "The Deposit amount must be a positive number of dollars in whole cents." },
    { label: "a fraction of a cent", input: { ...deposit, amount: 10.005 }, message: "The Deposit amount must be a positive number of dollars in whole cents." },
    { label: "an amount that is not a number", input: { ...deposit, amount: Number.NaN }, message: "The Deposit amount must be a positive number of dollars in whole cents." },
    { label: "an amount beyond twelve digits of cents", input: { ...deposit, amount: 10_000_000_000 }, message: "The Deposit amount must be a positive number of dollars in whole cents." },
    { label: "an empty tenant", input: { ...deposit, tenantId: "" }, message: "tenantId must be 1 to 500 characters to be stored on the Checkout Session." },
    { label: "an over-long gate id", input: { ...deposit, gateId: "g".repeat(501) }, message: "gateId must be 1 to 500 characters to be stored on the Checkout Session." },
    { label: "an idempotency key with a space", input: { ...deposit, idempotencyKey: "policy gate" }, message: "The idempotency key must be 1 to 255 visible ASCII characters without spaces." },
    { label: "an over-long idempotency key", input: { ...deposit, idempotencyKey: "k".repeat(256) }, message: "The idempotency key must be 1 to 255 visible ASCII characters without spaces." },
  ])("refuses $label before sending anything", async ({ input, message }) => {
    const { scripted, stripe } = setup([]);

    const error = await capture(stripe.createCheckoutSession(input));

    expect(error).toMatchObject({ message, service: "stripe", outcome: "not_performed" });
    expect(scripted.requests).toHaveLength(0);
  });

  it.each([
    { label: "a relative path", value: "/studio-app" },
    { label: "another scheme", value: "ftp://agencyos.example.test" },
    { label: "a query", value: "https://agencyos.example.test/?a=1" },
    { label: "credentials", value: "https://user:pass@agencyos.example.test" },
  ])("names AGENCYOS_APP_URL, not its value, when it is $label", async ({ value }) => {
    const { scripted, stripe } = setup([], { AGENCYOS_APP_URL: value });

    const error = await capture(stripe.createCheckoutSession(deposit));

    expect(error.message).toBe(
      "AGENCYOS_APP_URL (or AUTH_URL) is set but cannot be used. Set it to an absolute http(s) URL such as https://agencyos.example.com, without a query or fragment.",
    );
    expect(error.message).not.toContain(value);
    expect(scripted.requests).toHaveLength(0);
  });

  it.each([
    { label: "a publishable key", value: "pk_test_placeholder" },
    { label: "a key with a line break", value: "sk_test_place\nholder" },
  ])("refuses $label without quoting it", async ({ value }) => {
    const { scripted, stripe } = setup([], { STRIPE_SECRET_KEY: value });

    const error = await capture(stripe.createCheckoutSession(deposit));

    expect(error.message).toBe(
      "STRIPE_SECRET_KEY is set but cannot be used. Set it to a Stripe secret key (sk_...) or restricted key (rk_...), without line breaks.",
    );
    expect(scripted.requests).toHaveLength(0);
  });

  it("reports a refusal with Stripe's explanation as not performed", async () => {
    const { scripted, stripe } = setup([
      {
        status: 400,
        json: stripeError(
          "invalid_request_error",
          "Invalid integer: abc",
          "parameter_invalid_integer",
        ),
      },
    ]);

    const error = await capture(stripe.createCheckoutSession(deposit));

    expect(error).toMatchObject({
      message: "Deposits (Stripe Checkout) request failed (400): Invalid integer: abc",
      status: 400,
      code: "parameter_invalid_integer",
      outcome: "not_performed",
      retryable: false,
    });
    expect(scripted.requests).toHaveLength(1);
  });

  it("keeps the key out of an authentication failure and says what to check", async () => {
    const { stripe } = setup([
      {
        status: 401,
        json: stripeError("invalid_request_error", `Invalid API Key provided: ${KEY}`),
      },
    ]);

    const error = await capture(stripe.createCheckoutSession(deposit));

    expect(error.message).toBe(
      "Deposits (Stripe Checkout) request failed (401): Invalid API Key provided: [redacted]. Check that STRIPE_SECRET_KEY is a current Stripe secret key.",
    );
    expect(error.message).not.toContain(KEY);
    expect(error.outcome).toBe("not_performed");
  });

  it.each([
    { label: "a refusal quoting the key", step: { status: 400, json: stripeError("invalid_request_error", `Bad key ${KEY}`) } },
    { label: "a server error quoting the key", step: { status: 500, text: `upstream saw ${KEY}` } },
    { label: "a lost answer", step: new TypeError(`connect failed for ${KEY}`) },
    { label: "an unreadable success", step: { status: 200, json: { echo: KEY } } },
  ])("keeps the key out of the error for $label", async ({ step }) => {
    const { stripe } = setup([step]);

    const error = await capture(
      stripe.createCheckoutSession({ ...deposit, idempotencyKey: undefined }),
    );

    expect(error.message).not.toContain(KEY);
  });

  it("names the missing permission of a restricted key", async () => {
    const { stripe } = setup([
      {
        status: 403,
        json: stripeError(
          "invalid_request_error",
          "The provided key 'rk_test_***' does not have the required permissions for this endpoint.",
        ),
      },
    ]);

    const error = await capture(stripe.createCheckoutSession(deposit));

    expect(error.message).toBe(
      "Deposits (Stripe Checkout) request failed (403): The provided key 'rk_test_***' does not have the required permissions for this endpoint. STRIPE_SECRET_KEY lacks a permission this call needs; if it is a restricted key, add the permission Stripe names.",
    );
    expect(error.outcome).toBe("not_performed");
  });

  it("sends a write without an idempotency key exactly once, even on a 503", async () => {
    const { scripted, stripe } = setup([{ status: 503 }, { status: 200, json: sessionBody }]);

    const error = await capture(
      stripe.createCheckoutSession({ ...deposit, idempotencyKey: undefined }),
    );

    expect(error).toMatchObject({ status: 503, outcome: "unknown" });
    expect(scripted.requests).toHaveLength(1);
  });

  it("sends a write without an idempotency key once on a 429 and reports it not performed", async () => {
    const { scripted, stripe } = setup([{ status: 429, json: stripeError("invalid_request_error", "Too many requests") }]);

    const error = await capture(
      stripe.createCheckoutSession({ ...deposit, idempotencyKey: undefined }),
    );

    expect(error).toMatchObject({ status: 429, outcome: "not_performed" });
    expect(scripted.requests).toHaveLength(1);
  });

  it("retries a keyed write with the same key after a 503 or a lost answer", async () => {
    const { scripted, stripe } = setup([
      { status: 503 },
      new TypeError("fetch failed"),
      { status: 200, json: sessionBody },
    ]);

    await expect(stripe.createCheckoutSession(deposit)).resolves.toMatchObject({ id: sessionBody.id });

    expect(scripted.requests).toHaveLength(3);
    expect(scripted.requests.map((request) => request.headers["idempotency-key"])).toEqual([
      "policy-gate/gate-1",
      "policy-gate/gate-1",
      "policy-gate/gate-1",
    ]);
    expect(new Set(scripted.requests.map((request) => request.body)).size).toBe(1);
  });

  it("reports a keyed write as not performed when every attempt was rate limited", async () => {
    const { scripted, stripe } = setup([{ status: 429 }, { status: 429 }, { status: 429 }]);

    const error = await capture(stripe.createCheckoutSession(deposit));

    expect(error).toMatchObject({ status: 429, outcome: "not_performed" });
    expect(scripted.requests).toHaveLength(3);
  });

  it("reports a write whose answer never came as unknown", async () => {
    const { stripe } = setup([new TypeError("fetch failed")]);

    const error = await capture(
      stripe.createCheckoutSession({ ...deposit, idempotencyKey: undefined }),
    );

    expect(error).toMatchObject({
      message: "Deposits (Stripe Checkout) could not be reached",
      outcome: "unknown",
    });
    expect(error.cause).toBeInstanceOf(TypeError);
  });

  it("waits and retries with the same key while another request holds it", async () => {
    const inUse = {
      status: 409,
      json: stripeError(
        "idempotency_error",
        "There is currently another in-progress request using this Idempotent Key.",
        "idempotency_key_in_use",
      ),
    };
    const { scripted, stripe } = setup([inUse, { status: 200, json: sessionBody }]);

    await expect(stripe.createCheckoutSession(deposit)).resolves.toMatchObject({ id: sessionBody.id });
    expect(scripted.requests).toHaveLength(2);
  });

  it("reports a key still in use after every retry as unknown", async () => {
    const inUse = () => ({
      status: 409,
      json: stripeError("idempotency_error", "Another request is using this key.", "idempotency_key_in_use"),
    });
    const { scripted, stripe } = setup([inUse(), inUse(), inUse()]);

    const error = await capture(stripe.createCheckoutSession(deposit));

    expect(error).toMatchObject({ status: 409, code: "idempotency_key_in_use", outcome: "unknown" });
    expect(scripted.requests).toHaveLength(3);
  });

  it("reports a key reused with other parameters as unknown and does not retry", async () => {
    const { scripted, stripe } = setup([
      {
        status: 400,
        json: stripeError(
          "idempotency_error",
          "Keys for idempotent requests can only be used with the same parameters they were first used with.",
        ),
      },
    ]);

    const error = await capture(stripe.createCheckoutSession(deposit));

    expect(error).toMatchObject({ status: 400, outcome: "unknown", retryable: false });
    expect(scripted.requests).toHaveLength(1);
  });

  it("stops retrying when Stripe says not to", async () => {
    const { scripted, stripe } = setup([
      { status: 503, headers: { "stripe-should-retry": "false" } },
      { status: 200, json: sessionBody },
    ]);

    const error = await capture(stripe.createCheckoutSession(deposit));

    expect(error).toMatchObject({ status: 503, outcome: "unknown", retryable: false });
    expect(scripted.requests).toHaveLength(1);
  });

  it("retries a keyed write Stripe says to retry, even after a 4xx", async () => {
    const { scripted, stripe } = setup([
      {
        status: 429,
        headers: { "stripe-should-retry": "true" },
        json: stripeError("invalid_request_error", "This object cannot be accessed right now.", "lock_timeout"),
      },
      { status: 400, headers: { "stripe-should-retry": "true" } },
      { status: 200, json: sessionBody },
    ]);

    await expect(stripe.createCheckoutSession(deposit)).resolves.toMatchObject({ id: sessionBody.id });
    expect(scripted.requests).toHaveLength(3);
  });

  it("does not let Stripe-Should-Retry resend a write without an idempotency key", async () => {
    const { scripted, stripe } = setup([
      { status: 400, headers: { "stripe-should-retry": "true" } },
      { status: 200, json: sessionBody },
    ]);

    const error = await capture(
      stripe.createCheckoutSession({ ...deposit, idempotencyKey: undefined }),
    );

    expect(error).toMatchObject({ status: 400, outcome: "not_performed" });
    expect(scripted.requests).toHaveLength(1);
  });

  it.each([
    { label: "an empty body", step: { status: 200 } },
    { label: "a body without a url", step: { status: 200, json: { ...sessionBody, url: null } } },
    { label: "a plain-http url", step: { status: 200, json: { ...sessionBody, url: "http://checkout.stripe.com/c/pay/cs_test_1" } } },
    { label: "another currency", step: { status: 200, json: { ...sessionBody, currency: "eur" } } },
    { label: "a fractional amount", step: { status: 200, json: { ...sessionBody, amount_total: 12.5 } } },
    { label: "an expired session", step: { status: 200, json: { ...sessionBody, status: "expired" } } },
    { label: "another object", step: { status: 200, json: { ...sessionBody, object: "payment_intent" } } },
    { label: "an error object", step: { status: 200, json: stripeError("api_error", "Something went wrong") } },
  ])("reports a 2xx with $label as unknown, never a guess", async ({ step }) => {
    const { stripe } = setup([step]);

    const error = await capture(stripe.createCheckoutSession(deposit));

    expect(error).toMatchObject({
      message:
        "Stripe accepted the Checkout Session but its answer could not be read. Check the Stripe Dashboard before requesting the Deposit again.",
      status: 200,
      outcome: "unknown",
    });
  });
});

describe("Stripe HTTP client expireCheckoutSession", () => {
  const SESSION_ID = sessionBody.id;
  const EXPIRE_KEY = "policy-gate/gate-1/expire";
  const expire = { sessionId: SESSION_ID, idempotencyKey: EXPIRE_KEY };
  const expireUrl = `https://api.stripe.com/v1/checkout/sessions/${SESSION_ID}/expire`;
  const retrieveUrl = `https://api.stripe.com/v1/checkout/sessions/${SESSION_ID}`;

  // The "Response" example of Expire a Checkout Session, trimmed, for this session:
  // https://docs.stripe.com/api/checkout/sessions/expire
  const expiredBody = {
    ...sessionBody,
    expires_at: 1679520812,
    payment_status: "unpaid",
    status: "expired",
    url: null,
  };
  // Retrieve a Checkout Session answers with the same object:
  // https://docs.stripe.com/api/checkout/sessions/retrieve
  const retrieved = (status: string, paymentStatus = "unpaid") => ({
    status: 200,
    json: { ...sessionBody, status, payment_status: paymentStatus, url: status === "open" ? SESSION_URL : null },
  });
  // Stripe documents only that it "Returns an error if the Checkout Session has
  // already expired or isn't in an expireable state", not its status or code.
  const notExpirable = {
    status: 400,
    json: stripeError("invalid_request_error", "This Checkout Session is not in an expirable state."),
  };

  it("posts the expire with the idempotency key and no body", async () => {
    const { scripted, stripe } = setup([{ status: 200, json: expiredBody }]);

    await expect(stripe.expireCheckoutSession(expire)).resolves.toBe("expired");

    expect(scripted.requests).toEqual([
      {
        url: expireUrl,
        method: "POST",
        headers: {
          authorization: `Bearer ${KEY}`,
          "idempotency-key": EXPIRE_KEY,
          "stripe-version": "2026-11-18.endive",
        },
        body: undefined,
        json: undefined,
      },
    ]);
  });

  it("counts a session Stripe had already expired as expired, reading it back with one GET", async () => {
    const { scripted, stripe } = setup([notExpirable, retrieved("expired")]);

    await expect(stripe.expireCheckoutSession(expire)).resolves.toBe("expired");

    expect(scripted.requests[1]).toEqual({
      url: retrieveUrl,
      method: "GET",
      headers: { authorization: `Bearer ${KEY}`, "stripe-version": "2026-11-18.endive" },
      body: undefined,
      json: undefined,
    });
    expect(scripted.remaining()).toBe(0);
  });

  it.each([
    { label: "paid", paymentStatus: "paid" },
    { label: "still processing a delayed payment", paymentStatus: "unpaid" },
  ])("reports a session the Client completed ($label) as complete, never expired", async ({ paymentStatus }) => {
    const { scripted, stripe } = setup([notExpirable, retrieved("complete", paymentStatus)]);

    await expect(stripe.expireCheckoutSession(expire)).resolves.toBe("complete");
    expect(scripted.requests.map((request) => request.method)).toEqual(["POST", "GET"]);
  });

  it.each([
    { label: "is still open", step: retrieved("open") },
    { label: "comes back as another session", step: { status: 200, json: { ...sessionBody, id: "cs_test_other", status: "expired" } } },
    { label: "comes back as another object", step: { status: 200, json: { ...sessionBody, object: "payment_intent", status: "expired" } } },
    { label: "comes back without a status", step: { status: 200, json: { ...sessionBody, status: null } } },
  ])("rejects with Stripe's refusal when the session read back $label", async ({ step }) => {
    const { stripe } = setup([notExpirable, step]);

    const error = await capture(stripe.expireCheckoutSession(expire));

    expect(error).toMatchObject({
      message: "Deposits (Stripe Checkout) request failed (400): This Checkout Session is not in an expirable state.",
      status: 400,
      outcome: "not_performed",
    });
  });

  it("rejects with Stripe's refusal when the session cannot be read back", async () => {
    const { scripted, stripe } = setup([notExpirable, { status: 500 }, { status: 502 }, { status: 503 }]);

    const error = await capture(stripe.expireCheckoutSession(expire));

    expect(error).toMatchObject({ status: 400, outcome: "not_performed" });
    expect(scripted.requests.map((request) => request.method)).toEqual(["POST", "GET", "GET", "GET"]);
  });

  it("retries the keyed expire with the same key after a lost answer", async () => {
    const { scripted, stripe } = setup([new TypeError("fetch failed"), { status: 200, json: expiredBody }]);

    await expect(stripe.expireCheckoutSession(expire)).resolves.toBe("expired");

    expect(scripted.requests.map((request) => [request.method, request.url, request.headers["idempotency-key"]])).toEqual([
      ["POST", expireUrl, EXPIRE_KEY],
      ["POST", expireUrl, EXPIRE_KEY],
    ]);
  });

  it.each([
    { label: "a server error on every attempt", steps: [{ status: 500 }, { status: 500 }, { status: 500 }], status: 500 },
    { label: "no answer on any attempt", steps: [new TypeError("fetch failed"), new TypeError("fetch failed"), new TypeError("fetch failed")], status: undefined },
  ])("reports $label as unknown without reading the session", async ({ steps, status }) => {
    const { scripted, stripe } = setup(steps);

    const error = await capture(stripe.expireCheckoutSession(expire));

    expect(error).toMatchObject({ status, outcome: "unknown" });
    expect(scripted.requests.map((request) => request.method)).toEqual(["POST", "POST", "POST"]);
  });

  it("reports a key reused with other parameters as unknown without reading the session", async () => {
    const { scripted, stripe } = setup([
      {
        status: 400,
        json: stripeError(
          "idempotency_error",
          "Keys for idempotent requests can only be used with the same parameters they were first used with.",
        ),
      },
    ]);

    const error = await capture(stripe.expireCheckoutSession(expire));

    expect(error).toMatchObject({ status: 400, outcome: "unknown" });
    expect(scripted.requests).toHaveLength(1);
  });

  it.each([
    { label: "a still-open session", body: { ...expiredBody, status: "open" } },
    { label: "another session", body: { ...expiredBody, id: "cs_test_other" } },
    { label: "an error object", body: stripeError("api_error", "Something went wrong") },
    { label: "an empty body", body: undefined },
  ])("reports a 2xx naming $label as unknown, never as expired", async ({ body }) => {
    const { scripted, stripe } = setup([{ status: 200, json: body }]);

    const error = await capture(stripe.expireCheckoutSession(expire));

    expect(error).toMatchObject({
      message:
        "Stripe accepted the expiry of the Checkout Session but its answer could not be read. Check the session in the Stripe Dashboard.",
      status: 200,
      outcome: "unknown",
    });
    expect(scripted.requests).toHaveLength(1);
  });

  it.each(["", "../../v1/account", "cs_test_1/expire", "cs_test_1?expand[]=x", "pi_3MtwBwLkdIwHu7ix28a3tqPa", "cs_test_ü"])(
    "refuses the session id %j before sending anything",
    async (sessionId) => {
      const { scripted, stripe } = setup([]);

      const error = await capture(stripe.expireCheckoutSession({ ...expire, sessionId }));

      expect(error).toMatchObject({
        message:
          "The Checkout Session id must be one Stripe issued (cs_ followed by letters, digits and underscores).",
        outcome: "not_performed",
      });
      expect(scripted.requests).toHaveLength(0);
    },
  );

  it.each(["policy gate/expire", "k".repeat(256), ""])("refuses the idempotency key %j before sending anything", async (idempotencyKey) => {
    const { scripted, stripe } = setup([]);

    const error = await capture(stripe.expireCheckoutSession({ ...expire, idempotencyKey }));

    expect(error.message).toBe("The idempotency key must be 1 to 255 visible ASCII characters without spaces.");
    expect(scripted.requests).toHaveLength(0);
  });

  it("checks the settings before sending anything, without quoting them", async () => {
    const { scripted, stripe } = setup([], { STRIPE_SECRET_KEY: "pk_test_placeholder" });

    const error = await capture(stripe.expireCheckoutSession(expire));

    expect(error.message).toContain("STRIPE_SECRET_KEY is set but cannot be used.");
    expect(error.message).not.toContain("pk_test_placeholder");
    expect(scripted.requests).toHaveLength(0);
  });

  it.each([
    { label: "a refusal and a read quoting the key", steps: [
      { status: 401, json: stripeError("invalid_request_error", `Invalid API Key provided: ${KEY}`) },
      { status: 401, json: stripeError("invalid_request_error", `Invalid API Key provided: ${KEY}`) },
    ] },
    { label: "server errors quoting the key", steps: [{ status: 500, text: `upstream saw ${KEY}` }, { status: 500, text: `upstream saw ${KEY}` }, { status: 500, text: `upstream saw ${KEY}` }] },
    { label: "lost answers quoting the key", steps: [new TypeError(`connect failed for ${KEY}`), new TypeError(`connect failed for ${KEY}`), new TypeError(`connect failed for ${KEY}`)] },
    { label: "an unreadable success quoting the key", steps: [{ status: 200, json: { echo: KEY } }] },
  ])("keeps the key out of the error for $label", async ({ steps }) => {
    const { stripe } = setup(steps);

    const error = await capture(stripe.expireCheckoutSession(expire));

    expect(error.message).not.toContain(KEY);
  });
});

describe("verifyStripeConnection", () => {
  it("reads the account with one GET and no body", async () => {
    const { scripted, deps } = setup([{ status: 200, json: accountBody }]);

    await verifyStripeConnection(config, deps);

    expect(scripted.requests).toEqual([
      {
        url: "https://api.stripe.com/v1/account",
        method: "GET",
        headers: {
          authorization: `Bearer ${KEY}`,
          "stripe-version": "2026-11-18.endive",
        },
        body: undefined,
        json: undefined,
      },
    ]);
  });

  it("names the account and says the key is a test-mode key", async () => {
    const { deps } = setup([{ status: 200, json: accountBody }]);

    await expect(verifyStripeConnection(config, deps)).resolves.toEqual({
      account: "Synthetic Studio (acct_1Nv0FGQ9RKHgCVdK), test-mode secret key",
    });
  });

  it("falls back to the business name, then the id, and tells a live-mode key", async () => {
    const live = { ...config, STRIPE_SECRET_KEY: "rk_live_placeholder" };
    const named = setup([
      {
        status: 200,
        json: { ...accountBody, settings: { dashboard: { display_name: null } }, business_profile: { name: "Synthetic LLC" } },
      },
    ]);
    await expect(verifyStripeConnection(live, named.deps)).resolves.toEqual({
      account: "Synthetic LLC (acct_1Nv0FGQ9RKHgCVdK), live-mode restricted key",
    });

    const unnamed = setup([
      { status: 200, json: { ...accountBody, settings: { dashboard: { display_name: " " } } } },
    ]);
    await expect(verifyStripeConnection(live, unnamed.deps)).resolves.toEqual({
      account: "acct_1Nv0FGQ9RKHgCVdK, live-mode restricted key",
    });
  });

  it("says when the mode cannot be told from the key", async () => {
    const { deps } = setup([{ status: 200, json: accountBody }]);

    await expect(
      verifyStripeConnection({ ...config, STRIPE_SECRET_KEY: "sk_placeholder" }, deps),
    ).resolves.toEqual({
      account: "Synthetic Studio (acct_1Nv0FGQ9RKHgCVdK), secret key whose mode cannot be told from its prefix",
    });
  });

  it("accepts a restricted key that may not read the account", async () => {
    const { scripted, deps } = setup([
      { status: 403, json: stripeError("invalid_request_error", "The provided key does not have the required permissions.") },
    ]);

    await expect(
      verifyStripeConnection({ ...config, STRIPE_SECRET_KEY: "rk_test_placeholder" }, deps),
    ).resolves.toEqual({
      account: "Stripe accepted this test-mode restricted key but it may not read the account, so only the key was checked.",
    });
    expect(scripted.requests).toHaveLength(1);
  });

  it("fails on a 403 for a full secret key", async () => {
    const { deps } = setup([
      { status: 403, json: stripeError("invalid_request_error", "Forbidden.") },
    ]);

    const error = await capture(verifyStripeConnection(config, deps));
    expect(error).toMatchObject({ status: 403, outcome: "not_performed" });
  });

  it("fails on an unknown key without quoting it", async () => {
    const { scripted, deps } = setup([
      { status: 401, json: stripeError("invalid_request_error", `Invalid API Key provided: ${KEY}`) },
    ]);

    const error = await capture(verifyStripeConnection(config, deps));

    expect(error.message).not.toContain(KEY);
    expect(error).toMatchObject({ status: 401, retryable: false });
    expect(scripted.requests).toHaveLength(1);
  });

  it("retries the read after a 503, a 429 or a lost answer", async () => {
    const { scripted, deps, waits } = setup([
      { status: 503 },
      { status: 429, headers: { "retry-after": "1" } },
      { status: 200, json: accountBody },
    ]);

    await expect(verifyStripeConnection(config, deps)).resolves.toMatchObject({
      account: expect.stringContaining("acct_1Nv0FGQ9RKHgCVdK"),
    });
    expect(scripted.requests).toHaveLength(3);
    expect(waits).toEqual([200, 1_000]);

    const lost = setup([new TypeError("fetch failed"), { status: 200, json: accountBody }]);
    await expect(verifyStripeConnection(config, lost.deps)).resolves.toBeDefined();
    expect(lost.scripted.requests).toHaveLength(2);
  });

  it("reports a read that kept failing as not performed", async () => {
    const { scripted, deps } = setup([{ status: 500 }, { status: 502 }, { status: 503 }]);

    const error = await capture(verifyStripeConnection(config, deps));

    expect(error).toMatchObject({ status: 503, outcome: "not_performed" });
    expect(scripted.requests).toHaveLength(3);
  });

  it("refuses an answer without an account id", async () => {
    const { deps } = setup([{ status: 200, json: { object: "account" } }]);

    const error = await capture(verifyStripeConnection(config, deps));
    expect(error.message).toBe("Stripe answered without the account id.");
  });

  it("checks AGENCYOS_APP_URL before calling Stripe", async () => {
    const { scripted, deps } = setup([]);

    const error = await capture(
      verifyStripeConnection({ ...config, AGENCYOS_APP_URL: "agencyos.example.test" }, deps),
    );

    expect(error.message).toContain("AGENCYOS_APP_URL (or AUTH_URL) is set but cannot be used.");
    expect(scripted.requests).toHaveLength(0);
  });
});

describe("getStripeClient", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  const stubStripeEnv = (values: Record<string, string>) => {
    for (const name of ["STRIPE_SECRET_KEY", "AGENCYOS_APP_URL", "AUTH_URL", "STRIPE_WEBHOOK_SECRET"]) {
      vi.stubEnv(name, values[name] ?? "");
    }
  };

  it("fails closed and sends nothing while Stripe is not connected", async () => {
    const scripted = createScriptedFetch([]);
    vi.stubGlobal("fetch", scripted.fetch);
    stubStripeEnv({ AGENCYOS_APP_URL: APP_URL });

    const attempt = getStripeClient().createCheckoutSession(deposit);

    await expect(attempt).rejects.toBeInstanceOf(IntegrationNotConfiguredError);
    await expect(attempt).rejects.toMatchObject({
      service: "stripe",
      missing: ["STRIPE_SECRET_KEY"],
      outcome: "not_performed",
    });
    expect(scripted.requests).toHaveLength(0);
  });

  it("returns the HTTP adapter once the key and app URL are set", async () => {
    const scripted = createScriptedFetch([{ status: 200, json: sessionBody }]);
    vi.stubGlobal("fetch", scripted.fetch);
    stubStripeEnv({ STRIPE_SECRET_KEY: KEY, AUTH_URL: APP_URL });

    await expect(getStripeClient().createCheckoutSession(deposit)).resolves.toMatchObject({
      id: sessionBody.id,
      amount: 1250.5,
    });
    expect(scripted.requests.map((request) => request.url)).toEqual([
      "https://api.stripe.com/v1/checkout/sessions",
    ]);
    expect(scripted.requests[0]?.headers.authorization).toBe(`Bearer ${KEY}`);
  });

  it("fails closed for an expiry too and sends nothing while Stripe is not connected", async () => {
    const scripted = createScriptedFetch([]);
    vi.stubGlobal("fetch", scripted.fetch);
    stubStripeEnv({ AGENCYOS_APP_URL: APP_URL });

    await expect(
      getStripeClient().expireCheckoutSession({ sessionId: sessionBody.id, idempotencyKey: "policy-gate/gate-1/expire" }),
    ).rejects.toMatchObject({ service: "stripe", missing: ["STRIPE_SECRET_KEY"], outcome: "not_performed" });
    expect(scripted.requests).toHaveLength(0);
  });

  it("expires through the HTTP adapter once the key and app URL are set", async () => {
    const scripted = createScriptedFetch([{ status: 200, json: { ...sessionBody, status: "expired", url: null } }]);
    vi.stubGlobal("fetch", scripted.fetch);
    stubStripeEnv({ STRIPE_SECRET_KEY: KEY, AGENCYOS_APP_URL: APP_URL });

    await expect(
      getStripeClient().expireCheckoutSession({ sessionId: sessionBody.id, idempotencyKey: "policy-gate/gate-1/expire" }),
    ).resolves.toBe("expired");
    expect(scripted.requests.map((request) => [request.method, request.url])).toEqual([
      ["POST", `https://api.stripe.com/v1/checkout/sessions/${sessionBody.id}/expire`],
    ]);
  });

  it("stays disconnected when only the webhook signing secret is set", async () => {
    const scripted = createScriptedFetch([]);
    vi.stubGlobal("fetch", scripted.fetch);
    stubStripeEnv({ STRIPE_WEBHOOK_SECRET: "whsec_placeholder", AGENCYOS_APP_URL: APP_URL });

    await expect(getStripeClient().createCheckoutSession(deposit)).rejects.toMatchObject({
      service: "stripe",
      missing: ["STRIPE_SECRET_KEY"],
    });
    expect(scripted.requests).toHaveLength(0);
  });
});
