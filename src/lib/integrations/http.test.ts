import { describe, expect, it } from "vitest";
import { IntegrationError, findIntegrationError } from "./errors";
import { integrationRequest, readString, sanitizeProviderText } from "./http";
import { createScriptedFetch } from "./testing/scripted-fetch";

const noSleep = async () => undefined;

const capture = async (promise: Promise<unknown>): Promise<IntegrationError> => {
  try {
    await promise;
  } catch (error) {
    if (error instanceof IntegrationError) return error;
    throw error;
  }
  throw new Error("Expected the request to fail");
};

describe("integrationRequest", () => {
  it("sends the request as given and returns the parsed body", async () => {
    const scripted = createScriptedFetch([{ status: 200, json: { id: "abc" } }]);

    const response = await integrationRequest({
      service: "resend",
      method: "POST",
      url: "https://api.example.test/emails",
      headers: { authorization: "Bearer key", "content-type": "application/json" },
      body: JSON.stringify({ to: "a@b.test" }),
      fetch: scripted.fetch,
    });

    expect(response.status).toBe(200);
    expect(response.json).toEqual({ id: "abc" });
    expect(scripted.requests).toEqual([
      {
        url: "https://api.example.test/emails",
        method: "POST",
        headers: { authorization: "Bearer key", "content-type": "application/json" },
        body: '{"to":"a@b.test"}',
        json: { to: "a@b.test" },
      },
    ]);
  });

  it("returns undefined json for an empty or non-JSON body", async () => {
    const scripted = createScriptedFetch([{ status: 204 }, { status: 200, text: "ok" }]);
    const base = { service: "slack", method: "GET", url: "https://x.test", fetch: scripted.fetch } as const;

    expect((await integrationRequest(base)).json).toBeUndefined();
    const second = await integrationRequest(base);
    expect(second.text).toBe("ok");
    expect(second.json).toBeUndefined();
  });

  it("reports a refused write as not performed and does not retry it", async () => {
    const scripted = createScriptedFetch([
      { status: 422, json: { message: "The from address is not verified" } },
    ]);

    const error = await capture(
      integrationRequest({
        service: "resend",
        method: "POST",
        url: "https://api.example.test/emails",
        describeFailure: (response) => readString(response.json, "message"),
        fetch: scripted.fetch,
        sleep: noSleep,
      }),
    );

    expect(error.message).toBe(
      "Email delivery (Resend) request failed (422): The from address is not verified",
    );
    expect(error).toMatchObject({ service: "resend", status: 422, outcome: "not_performed", retryable: false });
    expect(scripted.requests).toHaveLength(1);
  });

  it("reports a 5xx on a write as unknown and never retries it by default", async () => {
    const scripted = createScriptedFetch([{ status: 502, text: "bad gateway" }]);

    const error = await capture(
      integrationRequest({
        service: "stripe",
        method: "POST",
        url: "https://api.example.test/v1/checkout/sessions",
        fetch: scripted.fetch,
        sleep: noSleep,
      }),
    );

    expect(error).toMatchObject({ status: 502, outcome: "unknown", retryable: true });
    expect(scripted.requests).toHaveLength(1);
  });

  it("reports a write that never answered as unknown", async () => {
    const scripted = createScriptedFetch([new TypeError("fetch failed")]);

    const error = await capture(
      integrationRequest({
        service: "resend",
        method: "POST",
        url: "https://api.example.test/emails",
        fetch: scripted.fetch,
      }),
    );

    expect(error.outcome).toBe("unknown");
    expect(error.message).toBe("Email delivery (Resend) could not be reached");
    expect(error.cause).toBeInstanceOf(TypeError);
    expect(scripted.requests).toHaveLength(1);
  });

  it("retries a write only when the caller marks it safe", async () => {
    const scripted = createScriptedFetch([
      { status: 503 },
      new TypeError("fetch failed"),
      { status: 200, json: { id: "re_1" } },
    ]);

    const response = await integrationRequest({
      service: "resend",
      method: "POST",
      url: "https://api.example.test/emails",
      headers: { "idempotency-key": "policy-gate/1" },
      retry: "safe",
      fetch: scripted.fetch,
      sleep: noSleep,
    });

    expect(response.json).toEqual({ id: "re_1" });
    expect(scripted.requests).toHaveLength(3);
    expect(scripted.requests.every((request) => request.headers["idempotency-key"] === "policy-gate/1")).toBe(true);
  });

  it("keeps a retried write unknown once any attempt may have been carried out", async () => {
    const scripted = createScriptedFetch([
      new TypeError("fetch failed"),
      { status: 429 },
      { status: 422, json: { message: "Idempotency key reused with a different body" } },
    ]);

    const error = await capture(
      integrationRequest({
        service: "stripe",
        method: "POST",
        url: "https://api.example.test/v1/checkout/sessions",
        headers: { "idempotency-key": "policy-gate/1" },
        retry: "safe",
        describeFailure: (response) => readString(response.json, "message"),
        fetch: scripted.fetch,
        sleep: noSleep,
      }),
    );

    expect(scripted.requests).toHaveLength(3);
    expect(error.status).toBe(422);
    expect(error.outcome).toBe("unknown");
  });

  it("reports a retried write as not performed when every attempt was refused", async () => {
    const scripted = createScriptedFetch([{ status: 429 }, { status: 429 }, { status: 429 }]);

    const error = await capture(
      integrationRequest({
        service: "stripe",
        method: "POST",
        url: "https://api.example.test/v1/checkout/sessions",
        headers: { "idempotency-key": "policy-gate/2" },
        retry: "safe",
        fetch: scripted.fetch,
        sleep: noSleep,
      }),
    );

    expect(scripted.requests).toHaveLength(3);
    expect(error.outcome).toBe("not_performed");
  });

  it("retries reads on 429, 5xx and transport failures, then gives up", async () => {
    const scripted = createScriptedFetch([
      { status: 429 },
      { status: 500 },
      new TypeError("fetch failed"),
    ]);

    const error = await capture(
      integrationRequest({
        service: "figma",
        method: "GET",
        url: "https://api.example.test/v1/files/abc",
        fetch: scripted.fetch,
        sleep: noSleep,
      }),
    );

    expect(error.outcome).toBe("not_performed");
    expect(scripted.requests).toHaveLength(3);
    expect(scripted.remaining()).toBe(0);
  });

  it("does not retry reads the service refused", async () => {
    const scripted = createScriptedFetch([{ status: 404 }]);

    const error = await capture(
      integrationRequest({
        service: "figma",
        method: "GET",
        url: "https://api.example.test/v1/files/missing",
        fetch: scripted.fetch,
        sleep: noSleep,
      }),
    );

    expect(error).toMatchObject({ status: 404, retryable: false });
    expect(scripted.requests).toHaveLength(1);
  });

  it("waits for a short Retry-After and refuses to wait for a long one", async () => {
    const waits: number[] = [];
    const short = createScriptedFetch([
      { status: 429, headers: { "retry-after": "2" } },
      { status: 200, json: { ok: true } },
    ]);
    await integrationRequest({
      service: "slack",
      method: "GET",
      url: "https://api.example.test/auth.test",
      fetch: short.fetch,
      sleep: async (ms) => {
        waits.push(ms);
      },
    });
    expect(waits).toEqual([2_000]);

    const long = createScriptedFetch([{ status: 429, headers: { "retry-after": "120" } }]);
    const error = await capture(
      integrationRequest({
        service: "slack",
        method: "GET",
        url: "https://api.example.test/auth.test",
        fetch: long.fetch,
        sleep: noSleep,
      }),
    );
    expect(error).toMatchObject({ status: 429, retryable: false, retryAfterSeconds: 120 });
    expect(long.requests).toHaveLength(1);
  });

  it("does not follow redirects", async () => {
    const scripted = createScriptedFetch([
      (request) => {
        expect(request.method).toBe("GET");
        return { status: 302, headers: { location: "https://elsewhere.test/" } };
      },
    ]);
    let redirectMode: RequestInit["redirect"];

    const error = await capture(
      integrationRequest({
        service: "github",
        method: "GET",
        url: "https://api.example.test/repos/a/b",
        fetch: (input, init) => {
          redirectMode = init.redirect;
          return scripted.fetch(input, init);
        },
        sleep: noSleep,
      }),
    );

    expect(redirectMode).toBe("manual");
    expect(error).toMatchObject({ status: 302, outcome: "not_performed", retryable: false });
  });

  it("aborts a request that outlives its deadline", async () => {
    const error = await capture(
      integrationRequest({
        service: "exa",
        method: "POST",
        url: "https://api.example.test/search",
        timeoutMs: 20,
        fetch: (_input, init) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
          }),
      }),
    );

    expect(error.message).toBe("Web research (Exa) did not answer within 20ms");
    expect(error.outcome).toBe("unknown");
  });

  it("scrubs credentials from provider error text", async () => {
    const scripted = createScriptedFetch([
      { status: 401, json: { error: { message: "Invalid API Key provided: sk_live_SECRET123" } } },
    ]);

    const error = await capture(
      integrationRequest({
        service: "stripe",
        method: "POST",
        url: "https://api.example.test/v1/checkout/sessions",
        secrets: ["sk_live_SECRET123"],
        describeFailure: (response) => readString(response.json, "error", "message"),
        fetch: scripted.fetch,
      }),
    );

    expect(error.message).toBe(
      "Deposits (Stripe Checkout) request failed (401): Invalid API Key provided: [redacted]",
    );
  });

  it("lets an adapter raise its own error class", async () => {
    class AdapterError extends IntegrationError {}
    const scripted = createScriptedFetch([{ status: 400 }]);

    await expect(
      integrationRequest({
        service: "exa",
        method: "POST",
        url: "https://api.example.test/search",
        createError: (message, details) => new AdapterError("exa", message, details),
        fetch: scripted.fetch,
      }),
    ).rejects.toBeInstanceOf(AdapterError);
  });
});

describe("helpers", () => {
  it("bounds and flattens provider text", () => {
    expect(sanitizeProviderText("line one\n\tline two  ")).toBe("line one line two");
    expect(sanitizeProviderText("x".repeat(400))).toHaveLength(301);
    expect(sanitizeProviderText("token abc", ["abc"])).toBe("token abc");
  });

  it("reads nested strings defensively", () => {
    expect(readString({ a: { b: "c" } }, "a", "b")).toBe("c");
    expect(readString({ a: { b: 3 } }, "a", "b")).toBeUndefined();
    expect(readString(null, "a")).toBeUndefined();
    expect(readString("text")).toBe("text");
  });

  it("finds an integration error through a cause chain", () => {
    const inner = new IntegrationError("resend", "refused", { status: 422 });
    const wrapped = new Error("Email could not be sent", { cause: new Error("layer", { cause: inner }) });
    expect(findIntegrationError(wrapped)).toBe(inner);
    expect(findIntegrationError(new Error("plain"))).toBeNull();
    expect(findIntegrationError("not an error")).toBeNull();
  });
});
