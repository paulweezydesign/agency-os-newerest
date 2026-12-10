import { afterEach, describe, expect, it, vi } from "vitest";
import { IntegrationNotConfiguredError } from "@/lib/integrations/errors";
import type { IntegrationValues } from "@/lib/integrations/registry";
import {
  createScriptedFetch,
  type ScriptedStep,
} from "@/lib/integrations/testing/scripted-fetch";
import { ResendClientError, type ResendEmail } from "./resend-client";
import {
  createResendHttpClient,
  verifyResendConnection,
} from "./resend-http-client";
import { getResendClient } from "./get-resend-client";

const API_KEY = "test-token";
const config: IntegrationValues<"resend"> = {
  RESEND_API_KEY: API_KEY,
  AGENCYOS_EMAIL_FROM: "Studio <studio@example.test>",
};

const email: ResendEmail = {
  to: "lead@client.test",
  subject: "Your proposal",
  body: "Hello,\n\nThe proposal is attached.",
  clientId: "client-1",
};

// The documented Send Email response.
const sentBody = { id: "49a3999c-0ce1-4ea6-ab68-afcd6dc2e794" };

// Modelled on the documented List Domains response.
const domainsBody = {
  object: "list",
  has_more: false,
  data: [
    {
      id: "d91cd9bd-1176-453e-8fc1-35364d380206",
      name: "example.test",
      status: "verified",
      created_at: "2026-04-26 20:21:26.347412+00",
      region: "us-east-1",
      open_tracking: true,
      click_tracking: false,
      capabilities: { sending: "enabled", receiving: "disabled" },
    },
  ],
};

// Resend's error body: { statusCode, name, message }.
const resendError = (statusCode: number, name: string, message: string) => ({
  status: statusCode,
  json: { statusCode, name, message },
});

const setup = (
  steps: ScriptedStep[],
  overrides: Partial<IntegrationValues<"resend">> = {},
) => {
  const scripted = createScriptedFetch(steps);
  const waits: number[] = [];
  const deps = {
    fetch: scripted.fetch,
    sleep: async (ms: number) => {
      waits.push(ms);
    },
  };
  return {
    scripted,
    waits,
    deps,
    resend: createResendHttpClient({ ...config, ...overrides }, deps),
  };
};

const capture = async (promise: Promise<unknown>): Promise<ResendClientError> => {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ResendClientError) return error;
    throw error;
  }
  throw new Error("Expected the Resend call to fail");
};

describe("Resend HTTP client sendEmail", () => {
  it("posts the plain-text email to /emails as JSON from the configured sender", async () => {
    const { scripted, resend } = setup([{ status: 200, json: sentBody }]);

    await resend.sendEmail(email);

    expect(scripted.requests).toEqual([
      {
        url: "https://api.resend.com/emails",
        method: "POST",
        headers: {
          authorization: `Bearer ${API_KEY}`,
          "content-type": "application/json",
          accept: "application/json",
          "user-agent": "integration-http/1.0",
        },
        body: expect.any(String),
        json: {
          from: "Studio <studio@example.test>",
          to: ["lead@client.test"],
          subject: "Your proposal",
          text: "Hello,\n\nThe proposal is attached.",
        },
      },
    ]);
  });

  it("adds the configured reply-to address", async () => {
    const { scripted, resend } = setup([{ status: 200, json: sentBody }], {
      AGENCYOS_EMAIL_REPLY_TO: "hello@example.test",
    });

    await resend.sendEmail(email);

    expect(scripted.requests[0]?.json).toEqual({
      from: "Studio <studio@example.test>",
      to: ["lead@client.test"],
      subject: "Your proposal",
      text: "Hello,\n\nThe proposal is attached.",
      reply_to: "hello@example.test",
    });
  });

  it("sends the idempotency key in the Idempotency-Key header", async () => {
    const { scripted, resend } = setup([{ status: 200, json: sentBody }]);

    await resend.sendEmail({ ...email, idempotencyKey: "policy-gate/gate-1" });

    expect(scripted.requests[0]?.headers["idempotency-key"]).toBe(
      "policy-gate/gate-1",
    );
  });

  it("returns the email id Resend answered with", async () => {
    const { resend } = setup([{ status: 200, json: sentBody }]);

    await expect(resend.sendEmail(email)).resolves.toEqual({
      id: "49a3999c-0ce1-4ea6-ab68-afcd6dc2e794",
    });
  });

  it("trims a recipient address before sending it", async () => {
    const { scripted, resend } = setup([{ status: 200, json: sentBody }]);

    await resend.sendEmail({ ...email, to: "  lead@client.test " });

    expect(scripted.requests[0]?.json).toMatchObject({ to: ["lead@client.test"] });
  });

  it.each([
    "not-an-email",
    "lead@client",
    "two@client.test, three@client.test",
    "Lead <lead@client.test>",
    "lead@client.test\r\nBcc: other@client.test",
    "lead\u0000@client.test",
    "",
  ])("rejects the recipient %j before any request", async (to) => {
    const { scripted, resend } = setup([]);

    const error = await capture(resend.sendEmail({ ...email, to }));

    expect(error.message).toMatch(/^Invalid recipient/);
    expect(error.outcome).toBe("not_performed");
    expect(scripted.requests).toHaveLength(0);
  });

  it("rejects an email without a subject or body before any request", async () => {
    const { scripted, resend } = setup([]);

    await expect(resend.sendEmail({ ...email, subject: "  " })).rejects.toThrow(
      "The email has no subject.",
    );
    await expect(resend.sendEmail({ ...email, body: "" })).rejects.toThrow(
      "The email has no body.",
    );
    expect(scripted.requests).toHaveLength(0);
  });

  it.each(["", "x".repeat(257), "has space", "line\nbreak", "naïve"])(
    "rejects the idempotency key %j before any request",
    async (idempotencyKey) => {
      const { scripted, resend } = setup([]);

      await expect(
        resend.sendEmail({ ...email, idempotencyKey }),
      ).rejects.toBeInstanceOf(ResendClientError);
      expect(scripted.requests).toHaveLength(0);
    },
  );

  it("accepts a 256-character idempotency key", async () => {
    const { scripted, resend } = setup([{ status: 200, json: sentBody }]);

    await resend.sendEmail({ ...email, idempotencyKey: "k".repeat(256) });

    expect(scripted.requests).toHaveLength(1);
  });

  it("passes on Resend's explanation of a refusal as not performed", async () => {
    const { scripted, resend } = setup([
      resendError(
        403,
        "validation_error",
        "The example.test domain is not verified. Please, add and verify your domain.",
      ),
    ]);

    const error = await capture(resend.sendEmail(email));

    expect(error.message).toBe(
      "Email delivery (Resend) request failed (403): The example.test domain is not verified. Please, add and verify your domain.",
    );
    expect(error).toMatchObject({
      service: "resend",
      status: 403,
      code: "validation_error",
      outcome: "not_performed",
      retryable: false,
    });
    expect(scripted.requests).toHaveLength(1);
  });

  it("reports a missing field as not performed", async () => {
    const { resend } = setup([
      resendError(
        422,
        "missing_required_field",
        "The request body is missing one or more required fields.",
      ),
    ]);

    const error = await capture(resend.sendEmail(email));

    expect(error).toMatchObject({
      status: 422,
      code: "missing_required_field",
      outcome: "not_performed",
    });
  });

  it("tells the operator to check the key when Resend turns it away", async () => {
    const { resend } = setup([
      resendError(401, "validation_error", "API key is invalid"),
    ]);

    const error = await capture(resend.sendEmail(email));

    expect(error.message).toBe(
      "Email delivery (Resend) request failed (401): API key is invalid. Check that RESEND_API_KEY is an active Resend API key.",
    );
    expect(error.outcome).toBe("not_performed");
  });

  it("reports a rate limit as not performed and does not retry a send without a key", async () => {
    const { scripted, resend } = setup([
      {
        ...resendError(
          429,
          "rate_limit_exceeded",
          "Too many requests. Please limit the number of requests per second.",
        ),
        headers: { "retry-after": "1" },
      },
    ]);

    const error = await capture(resend.sendEmail(email));

    expect(error).toMatchObject({
      status: 429,
      code: "rate_limit_exceeded",
      outcome: "not_performed",
      retryAfterSeconds: 1,
    });
    expect(scripted.requests).toHaveLength(1);
  });

  it("sends a write without an idempotency key exactly once, and reports a 5xx as unknown", async () => {
    const { scripted, resend } = setup([
      resendError(503, "service_unavailable", "API is temporarily unavailable"),
      { status: 200, json: sentBody },
    ]);

    const error = await capture(resend.sendEmail(email));

    expect(error).toMatchObject({
      status: 503,
      code: "service_unavailable",
      outcome: "unknown",
    });
    expect(scripted.requests).toHaveLength(1);
    expect(scripted.remaining()).toBe(1);
  });

  it("reports a send that never answered as unknown and does not retry it", async () => {
    const { scripted, resend } = setup([new TypeError("fetch failed")]);

    const error = await capture(resend.sendEmail(email));

    expect(error.message).toBe("Email delivery (Resend) could not be reached");
    expect(error.outcome).toBe("unknown");
    expect(error.code).toBeUndefined();
    expect(scripted.requests).toHaveLength(1);
  });

  it("retries a send that carries an idempotency key, with the same key each time", async () => {
    const { scripted, waits, resend } = setup([
      resendError(503, "service_unavailable", "API is temporarily unavailable"),
      new TypeError("fetch failed"),
      { status: 200, json: sentBody },
    ]);

    await expect(
      resend.sendEmail({ ...email, idempotencyKey: "policy-gate/gate-1" }),
    ).resolves.toEqual({ id: sentBody.id });

    expect(scripted.requests).toHaveLength(3);
    expect(
      scripted.requests.map((request) => request.headers["idempotency-key"]),
    ).toEqual(["policy-gate/gate-1", "policy-gate/gate-1", "policy-gate/gate-1"]);
    expect(new Set(scripted.requests.map((request) => request.body)).size).toBe(1);
    expect(waits).toHaveLength(2);
  });

  it("reports a keyed send as unknown while another request with the key is still running", async () => {
    const concurrent = resendError(
      409,
      "concurrent_idempotent_requests",
      "There is another request in progress with the same idempotency key.",
    );
    const { scripted, resend } = setup([concurrent, concurrent, concurrent]);

    const error = await capture(
      resend.sendEmail({ ...email, idempotencyKey: "policy-gate/gate-1" }),
    );

    expect(error).toMatchObject({
      status: 409,
      code: "concurrent_idempotent_requests",
      outcome: "unknown",
    });
    expect(scripted.requests).toHaveLength(3);
  });

  it("keeps a keyed send unknown when a retry is refused after an attempt went unanswered", async () => {
    const rateLimited = {
      ...resendError(429, "rate_limit_exceeded", "Too many requests."),
      headers: { "retry-after": "1" },
    };
    const { scripted, resend } = setup([
      new TypeError("fetch failed"),
      rateLimited,
      rateLimited,
    ]);

    const error = await capture(
      resend.sendEmail({ ...email, idempotencyKey: "policy-gate/gate-1" }),
    );

    expect(error).toMatchObject({
      status: 429,
      code: "rate_limit_exceeded",
      outcome: "unknown",
    });
    expect(scripted.requests).toHaveLength(3);
  });

  it.each(["daily_quota_exceeded", "monthly_quota_exceeded"])(
    "does not retry a keyed send refused with %s",
    async (name) => {
      const { scripted, resend } = setup([
        resendError(429, name, "You have exceeded your email sending quota."),
        { status: 200, json: sentBody },
      ]);

      const error = await capture(
        resend.sendEmail({ ...email, idempotencyKey: "policy-gate/gate-1" }),
      );

      expect(error).toMatchObject({
        status: 429,
        code: name,
        outcome: "not_performed",
        retryable: false,
      });
      expect(scripted.requests).toHaveLength(1);
    },
  );

  it("refuses a reused idempotency key with a changed body as not performed", async () => {
    const { scripted, resend } = setup([
      resendError(
        409,
        "invalid_idempotent_request",
        "This idempotency key has been used with this HTTP method and endpoint within the last 24 hours, but the request body was modified and doesn't match the original request.",
      ),
    ]);

    const error = await capture(
      resend.sendEmail({ ...email, idempotencyKey: "policy-gate/gate-1" }),
    );

    expect(error).toMatchObject({
      status: 409,
      code: "invalid_idempotent_request",
      outcome: "not_performed",
      retryable: false,
    });
    expect(scripted.requests).toHaveLength(1);
  });

  it.each([
    ["no body", { status: 200 }],
    ["no id", { status: 200, json: { object: "email" } }],
    ["a non-string id", { status: 200, json: { id: 42 } }],
    ["an empty id", { status: 200, json: { id: "" } }],
    [
      "an error inside the success",
      { status: 200, json: { statusCode: 422, name: "validation_error", message: "Invalid" } },
    ],
  ])("treats a success with %s as unknown, never as sent", async (_label, step) => {
    const { scripted, resend } = setup([step as ScriptedStep]);

    const error = await capture(resend.sendEmail(email));

    expect(error.message).toBe(
      "Resend accepted the email but answered without an email id. Check the Resend logs before sending it again.",
    );
    expect(error).toMatchObject({ status: 200, outcome: "unknown", retryable: false });
    expect(scripted.requests).toHaveLength(1);
  });
});

describe("Resend HTTP client configuration", () => {
  it.each<[string, Partial<IntegrationValues<"resend">>]>([
    ["AGENCYOS_EMAIL_FROM", { AGENCYOS_EMAIL_FROM: "no-at-sign" }],
    ["AGENCYOS_EMAIL_FROM", { AGENCYOS_EMAIL_FROM: "Studio <studio@example.test" }],
    ["AGENCYOS_EMAIL_FROM", { AGENCYOS_EMAIL_FROM: "Studio\r\n<studio@example.test>" }],
    ["AGENCYOS_EMAIL_REPLY_TO", { AGENCYOS_EMAIL_REPLY_TO: "a@example.test, b@example.test" }],
    ["RESEND_API_KEY", { RESEND_API_KEY: "test-token\nx" }],
  ])("names %s, never its value, when it cannot be used", async (name, overrides) => {
    const { scripted, resend } = setup([], overrides);

    const error = await capture(resend.sendEmail(email));

    expect(error.message).toMatch(new RegExp(`^${name} is set but cannot be used`));
    for (const value of Object.values(overrides)) {
      expect(error.message).not.toContain(value);
    }
    expect(error.outcome).toBe("not_performed");
    expect(scripted.requests).toHaveLength(0);
  });

  it("accepts a bare sender address", async () => {
    const { scripted, resend } = setup([{ status: 200, json: sentBody }], {
      AGENCYOS_EMAIL_FROM: "studio@example.test",
    });

    await resend.sendEmail(email);

    expect(scripted.requests[0]?.json).toMatchObject({ from: "studio@example.test" });
  });
});

describe("Resend HTTP client credentials", () => {
  it.each<[string, ScriptedStep]>([
    ["a refusal", resendError(401, "validation_error", `API key is invalid: ${API_KEY}`)],
    ["a server error", resendError(500, "application_error", `Unexpected error for ${API_KEY}`)],
    ["a dropped connection", new TypeError(`fetch failed for ${API_KEY}`)],
  ])("keeps the API key out of the error message on %s", async (_label, step) => {
    const { resend } = setup([step]);

    const error = await capture(resend.sendEmail(email));

    expect(error.message).not.toContain(API_KEY);
  });

  it("redacts an API key Resend echoes back to the verify read", async () => {
    const steps: ScriptedStep[] = [
      resendError(400, "validation_error", `API key is invalid: ${API_KEY}`),
    ];
    const { deps } = setup(steps);

    const error = await capture(verifyResendConnection(config, deps));

    expect(error.message).toBe(
      "Email delivery (Resend) request failed (400): API key is invalid: [redacted]",
    );
  });
});

describe("verifyResendConnection", () => {
  it("makes one read of the domain list", async () => {
    const { scripted, deps } = setup([{ status: 200, json: domainsBody }]);

    await verifyResendConnection(config, deps);

    expect(scripted.requests).toEqual([
      {
        url: "https://api.resend.com/domains",
        method: "GET",
        headers: {
          authorization: `Bearer ${API_KEY}`,
          "content-type": "application/json",
          accept: "application/json",
          "user-agent": "integration-http/1.0",
        },
        body: undefined,
        json: undefined,
      },
    ]);
  });

  it("returns the sender domain and its status", async () => {
    const { deps } = setup([{ status: 200, json: domainsBody }]);

    await expect(verifyResendConnection(config, deps)).resolves.toEqual({
      account: "example.test (verified)",
    });
  });

  it("matches the sender domain without regard to case", async () => {
    const { deps } = setup([{ status: 200, json: domainsBody }]);

    await expect(
      verifyResendConnection(
        { ...config, AGENCYOS_EMAIL_FROM: "studio@Example.TEST" },
        deps,
      ),
    ).resolves.toEqual({ account: "example.test (verified)" });
  });

  it("explains that a sending-only key cannot read the account, and accepts it", async () => {
    const { scripted, deps } = setup([
      resendError(401, "restricted_api_key", "This API key is restricted to only send emails."),
    ]);

    await expect(verifyResendConnection(config, deps)).resolves.toEqual({
      account:
        "Sending-only API key. Resend lets this key send but not read the account, so the sender domain example.test was not checked.",
    });
    expect(scripted.requests).toHaveLength(1);
  });

  it("does not mistake an inactive key for a sending-only key", async () => {
    const { deps } = setup([
      resendError(403, "restricted_api_key", "API key is not active"),
    ]);

    const error = await capture(verifyResendConnection(config, deps));

    expect(error.message).toBe(
      "Email delivery (Resend) request failed (403): API key is not active",
    );
    expect(error).toMatchObject({ status: 403, code: "restricted_api_key", outcome: "not_performed" });
  });

  it("refuses when the sender domain is not on the account, naming the variable only", async () => {
    const { deps } = setup([
      { status: 200, json: { ...domainsBody, data: [{ ...domainsBody.data[0], name: "other.test" }] } },
    ]);

    const error = await capture(verifyResendConnection(config, deps));

    expect(error.message).toBe(
      "The domain of AGENCYOS_EMAIL_FROM is not one of this Resend account's domains. Add and verify it in Resend, or change AGENCYOS_EMAIL_FROM.",
    );
    expect(error.message).not.toContain("example.test");
  });

  it("passes on an invalid key as a refusal with a hint", async () => {
    const { deps } = setup([resendError(401, "missing_api_key", "Missing API Key")]);

    const error = await capture(verifyResendConnection(config, deps));

    expect(error.message).toBe(
      "Email delivery (Resend) request failed (401): Missing API Key. Check that RESEND_API_KEY is an active Resend API key.",
    );
    expect(error).toMatchObject({ status: 401, code: "missing_api_key", outcome: "not_performed" });
  });

  it.each([
    ["no body", { status: 200 }],
    ["no data list", { status: 200, json: { object: "list" } }],
    ["a domain without a name", { status: 200, json: { object: "list", data: [{ id: "d1" }] } }],
  ])("treats an answer with %s as malformed", async (_label, step) => {
    const { deps } = setup([step as ScriptedStep]);

    const error = await capture(verifyResendConnection(config, deps));

    expect(error.message).toBe(
      "Resend answered the domain list without a list of domains.",
    );
    expect(error.outcome).toBe("not_performed");
  });

  it("retries the read through a rate limit, a server error and a dropped connection", async () => {
    const { scripted, waits, deps } = setup([
      { ...resendError(429, "rate_limit_exceeded", "Too many requests."), headers: { "retry-after": "1" } },
      resendError(500, "application_error", "An unexpected error occurred."),
      { status: 200, json: domainsBody },
    ]);

    await expect(verifyResendConnection(config, deps)).resolves.toEqual({
      account: "example.test (verified)",
    });
    expect(scripted.requests).toHaveLength(3);
    expect(waits[0]).toBe(1_000);
  });

  it("reports a read that keeps failing as not performed", async () => {
    const { scripted, deps } = setup([
      new TypeError("fetch failed"),
      new TypeError("fetch failed"),
      new TypeError("fetch failed"),
    ]);

    const error = await capture(verifyResendConnection(config, deps));

    expect(error).toMatchObject({ outcome: "not_performed" });
    expect(scripted.requests).toHaveLength(3);
  });
});

describe("getResendClient", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("fails closed and sends nothing while Resend is not connected", async () => {
    const scripted = createScriptedFetch([]);
    vi.stubGlobal("fetch", scripted.fetch);
    vi.stubEnv("RESEND_API_KEY", "");
    vi.stubEnv("AGENCYOS_EMAIL_FROM", "studio@example.test");

    const attempt = getResendClient().sendEmail(email);

    await expect(attempt).rejects.toBeInstanceOf(IntegrationNotConfiguredError);
    await expect(attempt).rejects.toMatchObject({
      service: "resend",
      missing: ["RESEND_API_KEY"],
      outcome: "not_performed",
      message:
        "Email delivery (Resend) is not connected. Set RESEND_API_KEY in the server environment.",
    });
    expect(scripted.requests).toHaveLength(0);
  });

  it("returns the HTTP adapter once the key and sender are set", async () => {
    const scripted = createScriptedFetch([{ status: 200, json: sentBody }]);
    vi.stubGlobal("fetch", scripted.fetch);
    vi.stubEnv("RESEND_API_KEY", API_KEY);
    vi.stubEnv("AGENCYOS_EMAIL_FROM", "studio@example.test");
    vi.stubEnv("AGENCYOS_EMAIL_REPLY_TO", "hello@example.test");

    await expect(getResendClient().sendEmail(email)).resolves.toEqual({
      id: sentBody.id,
    });
    expect(scripted.requests).toHaveLength(1);
    expect(scripted.requests[0]).toMatchObject({
      url: "https://api.resend.com/emails",
      method: "POST",
      headers: { authorization: `Bearer ${API_KEY}` },
      json: { from: "studio@example.test", reply_to: "hello@example.test" },
    });
  });

  it("reads the environment on every call", async () => {
    const scripted = createScriptedFetch([{ status: 200, json: sentBody }]);
    vi.stubGlobal("fetch", scripted.fetch);

    vi.stubEnv("RESEND_API_KEY", API_KEY);
    vi.stubEnv("AGENCYOS_EMAIL_FROM", "");
    await expect(getResendClient().sendEmail(email)).rejects.toMatchObject({
      missing: ["AGENCYOS_EMAIL_FROM"],
    });

    vi.stubEnv("AGENCYOS_EMAIL_FROM", "studio@example.test");
    await expect(getResendClient().sendEmail(email)).resolves.toEqual({
      id: sentBody.id,
    });
    expect(scripted.requests).toHaveLength(1);
  });
});
