import { afterEach, describe, expect, it, vi } from "vitest";
import { IntegrationNotConfiguredError } from "@/lib/integrations/errors";
import {
  createScriptedFetch,
  type ScriptedStep,
} from "@/lib/integrations/testing/scripted-fetch";
import { ExaClientError } from "./exa-client";
import { createExaHttpClient } from "./exa-http-client";
import { getExaClient } from "./get-exa-client";

const API_KEY = "test-token";

// Modelled on the "Example response" of https://exa.ai/docs/search/quickstart.
const searchBody = {
  requestId: "c3174df2b9cd5afbc64cdf79f3719b19",
  resolvedSearchType: "",
  results: [
    {
      id: "https://arxiv.example.test/html/2608.21702",
      title:
        "From Association to Causation: Improving Retrieval Precision of Retrieval-Augmented Generation",
      url: "https://arxiv.example.test/html/2608.21702",
      highlights: [
        "Retrieval-Augmented Generation (RAG) grounds LLM generation on retrieved documents...\n...",
      ],
      image: "https://arxiv.example.test/icons/small.svg",
      favicon: "https://arxiv.example.test/icons/favicon-32x32.png",
    },
    {
      id: "https://blog.example.test/four-retrieval-techniques-improve-rag",
      title: "Four retrieval techniques to improve RAG you need to know",
      url: "https://blog.example.test/four-retrieval-techniques-improve-rag",
      publishedDate: "2025-04-14T00:00:00.000Z",
      highlights: [
        "It's not surprising, then, that we've seen a range of different approaches emerge.\n...",
      ],
      image: "https://blog.example.test/illustration.jpg",
    },
  ],
  searchTime: 1324.3,
  costDollars: { total: 0.007, search: { neural: 0.007 } },
};

// The envelope from https://exa.ai/docs/admin/error-codes#error-response-structure.
const errorBody = (error: string, tag: string) => ({
  requestId: "67207943fab9832d162b5317f4cca830",
  error,
  tag,
});

const setup = (steps: ScriptedStep[], apiKey = API_KEY) => {
  const scripted = createScriptedFetch(steps);
  const waits: number[] = [];
  const exa = createExaHttpClient(
    { EXA_API_KEY: apiKey },
    {
      fetch: scripted.fetch,
      sleep: async (ms) => {
        waits.push(ms);
      },
    },
  );
  return { scripted, waits, exa };
};

const capture = async (promise: Promise<unknown>): Promise<ExaClientError> => {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ExaClientError) return error;
    throw error;
  }
  throw new Error("Expected the search to fail");
};

describe("createExaHttpClient search", () => {
  it("sends the documented search request", async () => {
    const { scripted, exa } = setup([{ status: 200, json: searchBody }]);

    await exa.search({ query: "  retrieval augmented generation  " });

    expect(scripted.requests).toEqual([
      {
        url: "https://api.exa.ai/search",
        method: "POST",
        headers: {
          authorization: `Bearer ${API_KEY}`,
          "content-type": "application/json",
          accept: "application/json",
        },
        body: expect.any(String),
        json: {
          query: "retrieval augmented generation",
          type: "auto",
          numResults: 5,
          contents: { highlights: { maxCharacters: 500 } },
        },
      },
    ]);
  });

  it("passes numResults through", async () => {
    const { scripted, exa } = setup([{ status: 200, json: searchBody }]);

    await exa.search({ query: "rag", numResults: 2 });

    expect(scripted.requests[0]?.json).toMatchObject({ numResults: 2 });
  });

  it("maps results to title, url and a flattened snippet in Exa's order", async () => {
    const { exa } = setup([{ status: 200, json: searchBody }]);

    const results = await exa.search({ query: "rag" });

    expect(results).toEqual([
      {
        title:
          "From Association to Causation: Improving Retrieval Precision of Retrieval-Augmented Generation",
        url: "https://arxiv.example.test/html/2608.21702",
        snippet:
          "Retrieval-Augmented Generation (RAG) grounds LLM generation on retrieved documents... ...",
      },
      {
        title: "Four retrieval techniques to improve RAG you need to know",
        url: "https://blog.example.test/four-retrieval-techniques-improve-rag",
        snippet:
          "It's not surprising, then, that we've seen a range of different approaches emerge. ...",
      },
    ]);
  });

  it("bounds the snippet and title, and tolerates a null title or no highlights", async () => {
    const { exa } = setup([
      {
        status: 200,
        json: {
          results: [
            {
              title: "T".repeat(300),
              url: "https://a.example.test/",
              highlights: ["a".repeat(400), "b".repeat(400)],
            },
            { title: null, url: "https://b.example.test/" },
          ],
        },
      },
    ]);

    const [long, bare] = await exa.search({ query: "rag" });

    expect(long?.title).toHaveLength(200);
    expect(long?.title.endsWith("…")).toBe(true);
    expect(long?.snippet).toHaveLength(600);
    expect(long?.snippet.startsWith(`${"a".repeat(400)} b`)).toBe(true);
    expect(long?.snippet.endsWith("…")).toBe(true);
    expect(bare).toEqual({ title: "", url: "https://b.example.test/", snippet: "" });
  });

  it("never returns more results than were asked for", async () => {
    const { exa } = setup([{ status: 200, json: searchBody }]);

    const results = await exa.search({ query: "rag", numResults: 1 });

    expect(results).toHaveLength(1);
  });

  it.each([
    ["an empty query", { query: "   " }, "query is required"],
    ["zero results", { query: "rag", numResults: 0 }, "numResults must be a whole number from 1 to 100"],
    ["too many results", { query: "rag", numResults: 101 }, "numResults must be a whole number from 1 to 100"],
    ["a fractional count", { query: "rag", numResults: 2.5 }, "numResults must be a whole number from 1 to 100"],
  ])("rejects %s before any request", async (_label, input, message) => {
    const { scripted, exa } = setup([]);

    const error = await capture(exa.search(input));

    expect(error.message).toBe(message);
    expect(error.outcome).toBe("not_performed");
    expect(scripted.requests).toHaveLength(0);
  });

  it("refuses a key that cannot be sent in a header, without quoting it", async () => {
    const brokenKey = "test-token\nsecond-line";
    const { scripted, exa } = setup([], brokenKey);

    const error = await capture(exa.search({ query: "rag" }));

    expect(error.message).toContain("EXA_API_KEY");
    expect(error.message).not.toContain("test-token");
    expect(scripted.requests).toHaveLength(0);
  });
});

describe("createExaHttpClient failures", () => {
  it("reports a 400 refusal with Exa's explanation and sends it once", async () => {
    const { scripted, exa } = setup([
      {
        status: 400,
        json: errorBody(
          "Invalid request body | Validation error: Invalid value for type",
          "INVALID_REQUEST_BODY",
        ),
      },
    ]);

    const error = await capture(exa.search({ query: "rag" }));

    expect(error.message).toBe(
      "Web research (Exa) request failed (400): Invalid request body | Validation error: Invalid value for type (INVALID_REQUEST_BODY, request 67207943fab9832d162b5317f4cca830)",
    );
    expect(error).toMatchObject({
      service: "exa",
      status: 400,
      outcome: "not_performed",
      retryable: false,
    });
    expect(scripted.requests).toHaveLength(1);
  });

  it("explains a rejected key and scrubs the key from Exa's text", async () => {
    const { exa } = setup([
      {
        status: 401,
        json: errorBody(`Invalid API key ${API_KEY}`, "INVALID_API_KEY"),
      },
    ]);

    const error = await capture(exa.search({ query: "rag" }));

    expect(error.message).toBe(
      "Web research (Exa) request failed (401): Invalid API key [redacted] (INVALID_API_KEY, request 67207943fab9832d162b5317f4cca830). Check that EXA_API_KEY is a current key from the Exa dashboard.",
    );
    expect(error.outcome).toBe("not_performed");
  });

  it("falls back to the x-request-id header when the body is not Exa's envelope", async () => {
    const { exa } = setup([
      { status: 402, text: "Payment required", headers: { "x-request-id": "req-1" } },
    ]);

    const error = await capture(exa.search({ query: "rag" }));

    expect(error.message).toBe(
      "Web research (Exa) request failed (402): request req-1",
    );
  });

  it("retries a 429 after a short Retry-After", async () => {
    const { scripted, waits, exa } = setup([
      {
        status: 429,
        headers: { "retry-after": "2" },
        json: errorBody("Rate limit exceeded", "RATE_LIMIT_EXCEEDED"),
      },
      { status: 200, json: searchBody },
    ]);

    const results = await exa.search({ query: "rag" });

    expect(results).toHaveLength(2);
    expect(waits).toEqual([2_000]);
    expect(scripted.requests).toHaveLength(2);
  });

  it("does not wait out a long Retry-After", async () => {
    const { scripted, exa } = setup([
      {
        status: 429,
        headers: { "retry-after": "60" },
        json: errorBody("Rate limit exceeded", "RATE_LIMIT_EXCEEDED"),
      },
    ]);

    const error = await capture(exa.search({ query: "rag" }));

    expect(error).toMatchObject({
      status: 429,
      outcome: "not_performed",
      retryable: false,
      retryAfterSeconds: 60,
    });
    expect(scripted.requests).toHaveLength(1);
  });

  it("retries a 503, which Exa documents as not processed and not billed", async () => {
    const overloaded = {
      status: 503,
      json: errorBody("Service overloaded", "SERVICE_OVERLOADED"),
    };
    const { scripted, exa } = setup([overloaded, overloaded, overloaded]);

    const error = await capture(exa.search({ query: "rag" }));

    expect(error).toMatchObject({ status: 503, outcome: "not_performed" });
    expect(scripted.requests).toHaveLength(3);
    expect(scripted.remaining()).toBe(0);
  });

  it.each([500, 502, 504])(
    "sends a search that failed with %i only once and reports it as unknown",
    async (status) => {
      const { scripted, exa } = setup([
        { status, json: errorBody("Internal error", "INTERNAL_ERROR") },
        { status: 200, json: searchBody },
      ]);

      const error = await capture(exa.search({ query: "rag" }));

      expect(error).toMatchObject({ status, outcome: "unknown", retryable: false });
      expect(scripted.requests).toHaveLength(1);
    },
  );

  it("sends a search whose answer was lost only once and reports it as unknown", async () => {
    const { scripted, exa } = setup([
      new TypeError("fetch failed"),
      { status: 200, json: searchBody },
    ]);

    const error = await capture(exa.search({ query: "rag" }));

    expect(error.message).toBe("Web research (Exa) could not be reached");
    expect(error).toMatchObject({ outcome: "unknown", retryable: false });
    expect(error.cause).toBeInstanceOf(TypeError);
    expect(scripted.requests).toHaveLength(1);
  });

  it.each([
    ["no results list", { requestId: "r1" }],
    ["a non-JSON body", "<html>ok</html>"],
    ["a result without a url", { results: [{ title: "No link" }] }],
    ["a non-web url", { results: [{ title: "Script", url: "javascript:alert(1)" }] }],
    ["a numeric title", { results: [{ title: 7, url: "https://a.example.test/" }] }],
    [
      "highlights that are not strings",
      { results: [{ title: "x", url: "https://a.example.test/", highlights: [1] }] },
    ],
  ])("treats a 200 with %s as an error, not a guess", async (_label, body) => {
    const { scripted, exa } = setup([
      typeof body === "string"
        ? { status: 200, text: body }
        : { status: 200, json: body },
    ]);

    const error = await capture(exa.search({ query: "rag" }));

    expect(error).toMatchObject({ status: 200, outcome: "unknown" });
    expect(scripted.requests).toHaveLength(1);
  });

  it("reports an error envelope inside a 200 with Exa's explanation", async () => {
    const { exa } = setup([
      {
        status: 200,
        json: errorBody(`Search failed for key ${API_KEY}`, "INTERNAL_ERROR"),
      },
    ]);

    const error = await capture(exa.search({ query: "rag" }));

    expect(error.message).toBe(
      "Exa reported an error: Search failed for key [redacted] (INTERNAL_ERROR, request 67207943fab9832d162b5317f4cca830)",
    );
    expect(error).toMatchObject({ status: 200, outcome: "not_performed" });
  });

  it("keeps the key out of every error message", async () => {
    const echo = (status: number) => ({
      status,
      json: errorBody(`Rejected key ${API_KEY}`, "INVALID_API_KEY"),
    });
    const scenarios: ScriptedStep[][] = [
      [echo(400)],
      [echo(401)],
      [echo(403)],
      [echo(429), echo(429), echo(429)],
      [echo(500)],
      [echo(503), echo(503), echo(503)],
      [new TypeError(`connect failed with ${API_KEY}`)],
      [{ status: 200, json: errorBody(`Echo ${API_KEY}`, "X") }],
      [{ status: 200, text: `not json ${API_KEY}` }],
    ];

    for (const steps of scenarios) {
      const { exa } = setup(steps);
      const error = await capture(exa.search({ query: "rag" }));
      expect(error.message).not.toContain(API_KEY);
    }
  });
});

describe("getExaClient", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("fails closed and sends nothing while Exa is not connected", async () => {
    const scripted = createScriptedFetch([]);
    vi.stubGlobal("fetch", scripted.fetch);
    vi.stubEnv("EXA_API_KEY", "");

    const error = await getExaClient()
      .search({ query: "rag" })
      .catch((reason: unknown) => reason);

    expect(error).toBeInstanceOf(IntegrationNotConfiguredError);
    expect(error).toMatchObject({ service: "exa", missing: ["EXA_API_KEY"] });
    expect(scripted.requests).toHaveLength(0);
  });

  it("searches through the HTTP adapter once EXA_API_KEY is set", async () => {
    const scripted = createScriptedFetch([{ status: 200, json: searchBody }]);
    vi.stubGlobal("fetch", scripted.fetch);
    vi.stubEnv("EXA_API_KEY", API_KEY);

    const results = await getExaClient().search({ query: "rag" });

    expect(results).toHaveLength(2);
    expect(scripted.requests).toHaveLength(1);
    expect(scripted.requests[0]).toMatchObject({
      url: "https://api.exa.ai/search",
      method: "POST",
      headers: { authorization: `Bearer ${API_KEY}` },
    });
  });

  it("reads the environment on every call", async () => {
    const scripted = createScriptedFetch([{ status: 200, json: searchBody }]);
    vi.stubGlobal("fetch", scripted.fetch);

    vi.stubEnv("EXA_API_KEY", "");
    await expect(getExaClient().search({ query: "rag" })).rejects.toBeInstanceOf(
      IntegrationNotConfiguredError,
    );

    vi.stubEnv("EXA_API_KEY", API_KEY);
    await expect(getExaClient().search({ query: "rag" })).resolves.toHaveLength(2);
    expect(scripted.requests).toHaveLength(1);
  });
});
