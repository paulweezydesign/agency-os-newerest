import { describe, expect, it } from "vitest";
import { IntegrationError } from "@/lib/integrations/errors";
import { createScriptedFetch } from "@/lib/integrations/testing/scripted-fetch";
import { EmbeddingClientError } from "./embeddings";
import {
  createOpenAiEmbeddingClient,
  DEFAULT_EMBEDDING_MODEL,
  verifyOpenAiConnection,
} from "./openai-embedding-client";

const API_KEY = "test-token";
const config = { OPENAI_API_KEY: API_KEY };
const noSleep = async () => {};

// The response example from
// https://developers.openai.com/api/reference/resources/embeddings/methods/create
const embeddingResponse = {
  object: "list",
  data: [
    {
      object: "embedding",
      embedding: [0.26726124, 0.53452248, 0.80178373],
      index: 0,
    },
  ],
  model: "text-embedding-3-small",
  usage: { prompt_tokens: 2, total_tokens: 2 },
};

const errorBody = (message: string, type: string, code: string | null) => ({
  error: { message, type, param: null, code },
});

const rejection = async (promise: Promise<unknown>): Promise<EmbeddingClientError> => {
  const error = await promise.then(
    () => {
      throw new Error("expected a rejection");
    },
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(EmbeddingClientError);
  return error as EmbeddingClientError;
};

describe("createOpenAiEmbeddingClient", () => {
  it("posts one embeddings request as documented and returns the vector", async () => {
    const scripted = createScriptedFetch([{ json: embeddingResponse }]);
    const client = createOpenAiEmbeddingClient(config, { fetch: scripted.fetch });

    const vector = await client.embed("Hello world");

    expect(client.model).toBe(DEFAULT_EMBEDDING_MODEL);
    expect(client.model).toBe("text-embedding-3-small");
    expect(vector).toEqual([0.26726124, 0.53452248, 0.80178373]);
    expect(scripted.requests).toEqual([
      {
        url: "https://api.openai.com/v1/embeddings",
        method: "POST",
        headers: {
          authorization: "Bearer test-token",
          "content-type": "application/json",
          accept: "application/json",
        },
        body: expect.any(String),
        json: {
          input: "Hello world",
          model: "text-embedding-3-small",
          encoding_format: "float",
        },
      },
    ]);
    expect(scripted.remaining()).toBe(0);
  });

  it("uses AGENCYOS_EMBEDDING_MODEL when it is set", async () => {
    const scripted = createScriptedFetch([{ json: embeddingResponse }]);
    const client = createOpenAiEmbeddingClient(
      { ...config, AGENCYOS_EMBEDDING_MODEL: "text-embedding-3-large" },
      { fetch: scripted.fetch },
    );

    await client.embed("Hello world");

    expect(client.model).toBe("text-embedding-3-large");
    expect(scripted.requests[0]?.json).toMatchObject({
      model: "text-embedding-3-large",
    });
  });

  it("cuts the input to 8,192 UTF-8 bytes at a character boundary", async () => {
    const scripted = createScriptedFetch([
      { json: embeddingResponse },
      { json: embeddingResponse },
    ]);
    const client = createOpenAiEmbeddingClient(config, { fetch: scripted.fetch });
    // "é" is two bytes, so 8,192 bytes would end in the middle of one.
    const accented = `a${"é".repeat(5_000)}`;
    const exact = "b".repeat(8_192);

    await client.embed(accented);
    await client.embed(exact);

    const sent = scripted.requests.map(
      (request) => (request.json as { input: string }).input,
    );
    expect(new TextEncoder().encode(sent[0]).length).toBe(8_191);
    expect(sent[0]).toBe(`a${"é".repeat(4_095)}`);
    expect(sent[1]).toBe(exact);
  });

  it("refuses empty text without a request", async () => {
    const scripted = createScriptedFetch([]);
    const client = createOpenAiEmbeddingClient(config, { fetch: scripted.fetch });

    const error = await rejection(client.embed("   "));

    expect(error.outcome).toBe("not_performed");
    expect(scripted.requests).toHaveLength(0);
  });

  it("refuses a key that cannot be sent in a header, without quoting it", async () => {
    const scripted = createScriptedFetch([]);
    const client = createOpenAiEmbeddingClient(
      { OPENAI_API_KEY: "test-\ntoken" },
      { fetch: scripted.fetch },
    );

    const error = await rejection(client.embed("Hello"));

    expect(error.message).toMatch(/OPENAI_API_KEY/);
    expect(error.message).not.toContain("test-");
    expect(scripted.requests).toHaveLength(0);
  });

  it("never passes on a 401 message, which quotes part of the key", async () => {
    const scripted = createScriptedFetch([
      {
        status: 401,
        json: errorBody(
          "Incorrect API key provided: test-tok**oken. You can find your API key at https://platform.openai.com/account/api-keys.",
          "invalid_request_error",
          "invalid_api_key",
        ),
        headers: { "x-request-id": "req_123" },
      },
    ]);
    const client = createOpenAiEmbeddingClient(config, { fetch: scripted.fetch });

    const error = await rejection(client.embed("Hello"));

    expect(error.message).toBe(
      "AI model (OpenAI) request failed (401): invalid_api_key, request req_123. Check that OPENAI_API_KEY is a current key from the OpenAI dashboard.",
    );
    expect(error).toMatchObject({
      service: "openai",
      status: 401,
      outcome: "not_performed",
      retryable: false,
    });
    expect(scripted.requests).toHaveLength(1);
  });

  it("scrubs the key and anything key-shaped from a provider message", async () => {
    const scripted = createScriptedFetch([
      {
        status: 400,
        json: errorBody(
          "Bad input test-token near sk-proj-abc***xyz",
          "invalid_request_error",
          null,
        ),
      },
    ]);
    const client = createOpenAiEmbeddingClient(config, { fetch: scripted.fetch });

    const error = await rejection(client.embed("Hello"));

    expect(error.message).toBe(
      "AI model (OpenAI) request failed (400): Bad input [redacted] near [redacted]",
    );
  });

  it("retries a rate limit and an overloaded model", async () => {
    const scripted = createScriptedFetch([
      {
        status: 429,
        json: errorBody("Rate limit reached", "requests", "rate_limit_exceeded"),
        headers: { "retry-after": "1" },
      },
      {
        status: 503,
        json: errorBody(
          "The model is overloaded",
          "service_unavailable_error",
          "server_is_overloaded",
        ),
      },
      { json: embeddingResponse },
    ]);
    const slept: number[] = [];
    const client = createOpenAiEmbeddingClient(config, {
      fetch: scripted.fetch,
      sleep: async (ms) => {
        slept.push(ms);
      },
    });

    await expect(client.embed("Hello")).resolves.toHaveLength(3);
    expect(scripted.requests).toHaveLength(3);
    expect(slept[0]).toBe(1_000);
  });

  it.each([
    ["insufficient_quota", "insufficient_quota"],
    ["insufficient_quota", "credit_balance_exhausted"],
    ["invalid_request_error", "project_spend_limit_exceeded"],
  ])("does not retry a quota error (%s, %s)", async (type, code) => {
    const scripted = createScriptedFetch([
      { status: 429, json: errorBody("No credit left", type, code) },
    ]);
    const client = createOpenAiEmbeddingClient(config, {
      fetch: scripted.fetch,
      sleep: noSleep,
    });

    const error = await rejection(client.embed("Hello"));

    expect(error.retryable).toBe(false);
    expect(error.message).toMatch(/Add credits or raise the spend limit/);
    expect(scripted.requests).toHaveLength(1);
  });

  it("gives up after the retries on repeated server errors", async () => {
    const scripted = createScriptedFetch([
      { status: 500, json: errorBody("Server error", "server_error", null) },
      { status: 500, json: errorBody("Server error", "server_error", null) },
      { status: 500, json: errorBody("Server error", "server_error", null) },
    ]);
    const client = createOpenAiEmbeddingClient(config, {
      fetch: scripted.fetch,
      sleep: noSleep,
    });

    const error = await rejection(client.embed("Hello"));

    expect(error).toBeInstanceOf(IntegrationError);
    expect(error.status).toBe(500);
    expect(scripted.remaining()).toBe(0);
  });

  it.each([
    ["no data", { object: "list", data: [] }],
    ["a string embedding", { data: [{ embedding: "AAAA", index: 0 }] }],
    ["a non-number", { data: [{ embedding: [0.1, "x"], index: 0 }] }],
    ["an empty vector", { data: [{ embedding: [], index: 0 }] }],
  ])("rejects an answer with %s", async (_label, json) => {
    const scripted = createScriptedFetch([{ json }]);
    const client = createOpenAiEmbeddingClient(config, { fetch: scripted.fetch });

    const error = await rejection(client.embed("Hello"));

    expect(error.message).toBe(
      "OpenAI answered without an embedding AgencyOS can read.",
    );
  });
});

describe("verifyOpenAiConnection", () => {
  it("retrieves the embedding model and nothing else", async () => {
    const scripted = createScriptedFetch([
      {
        json: {
          id: "text-embedding-3-small",
          object: "model",
          created: 1705948997,
          owned_by: "system",
        },
        headers: { "openai-organization": "org-test" },
      },
    ]);

    const result = await verifyOpenAiConnection(config, { fetch: scripted.fetch });

    expect(result).toEqual({ account: "org-test" });
    expect(scripted.requests).toEqual([
      {
        url: "https://api.openai.com/v1/models/text-embedding-3-small",
        method: "GET",
        headers: {
          authorization: "Bearer test-token",
          accept: "application/json",
        },
        body: undefined,
        json: undefined,
      },
    ]);
  });

  it("encodes the configured model as one path segment", async () => {
    const scripted = createScriptedFetch([
      { json: { id: "custom/model", object: "model" } },
    ]);

    const result = await verifyOpenAiConnection(
      { ...config, AGENCYOS_EMBEDDING_MODEL: "custom/model" },
      { fetch: scripted.fetch },
    );

    expect(result).toEqual({ account: "OpenAI" });
    expect(scripted.requests[0]?.url).toBe(
      "https://api.openai.com/v1/models/custom%2Fmodel",
    );
  });

  it("reports a model the key cannot see", async () => {
    const scripted = createScriptedFetch([
      {
        status: 404,
        json: errorBody(
          "The model 'text-embedding-9' does not exist",
          "invalid_request_error",
          "model_not_found",
        ),
      },
    ]);

    const error = await rejection(
      verifyOpenAiConnection(
        { ...config, AGENCYOS_EMBEDDING_MODEL: "text-embedding-9" },
        { fetch: scripted.fetch },
      ),
    );

    expect(error.message).toBe(
      "AI model (OpenAI) request failed (404): The model 'text-embedding-9' does not exist (model_not_found)",
    );
  });
});
