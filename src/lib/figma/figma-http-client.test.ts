import { afterEach, describe, expect, it, vi } from "vitest";
import { IntegrationNotConfiguredError } from "@/lib/integrations/errors";
import {
  createScriptedFetch,
  type ScriptedStep,
} from "@/lib/integrations/testing/scripted-fetch";
import { FigmaClientError } from "./figma-client";
import {
  createFigmaHttpClient,
  verifyFigmaConnection,
} from "./figma-http-client";
import { getFigmaClient } from "./get-figma-client";

const TOKEN = "test-token";
const config = { FIGMA_ACCESS_TOKEN: TOKEN };
const noSleep = async () => undefined;

// Modelled on "Return value" of GET file metadata and the GetFileMetaResponse schema.
const fileMetaBody = {
  file: {
    name: "Homepage",
    folder_name: "Website",
    last_touched_at: "2026-11-30T10:15:00Z",
    creator: {
      id: "1001",
      handle: "Dana Designer",
      img_url: "https://images.example.test/dana.png",
    },
    last_touched_by: {
      id: "1002",
      handle: "Eli Editor",
      img_url: "https://images.example.test/eli.png",
    },
    thumbnail_url: "https://images.example.test/thumbnail.png",
    editorType: "figma",
    version: "2241",
    role: "viewer",
    link_access: "view",
    url: "https://www.figma.com/design/AbCdEf123/Homepage",
  },
};

// The User type, with the email only GET /v1/me returns.
const meBody = {
  id: "1001",
  handle: "Dana Designer",
  img_url: "https://images.example.test/dana.png",
  email: "dana@example.test",
};

const setup = (steps: ScriptedStep[]) => {
  const scripted = createScriptedFetch(steps);
  const waits: number[] = [];
  const deps = {
    fetch: scripted.fetch,
    sleep: async (ms: number) => {
      waits.push(ms);
    },
  };
  return { scripted, waits, deps, figma: createFigmaHttpClient(config, deps) };
};

const capture = async (promise: Promise<unknown>): Promise<FigmaClientError> => {
  try {
    await promise;
  } catch (error) {
    if (error instanceof FigmaClientError) return error;
    throw error;
  }
  throw new Error("Expected the Figma call to fail");
};

describe("Figma HTTP client getFile", () => {
  it("asks the file metadata endpoint for the file, with the token in X-Figma-Token", async () => {
    const { scripted, figma } = setup([{ status: 200, json: fileMetaBody }]);

    await figma.getFile({ fileKey: "AbCdEf123" });

    expect(scripted.requests).toEqual([
      {
        url: "https://api.figma.com/v1/files/AbCdEf123/meta",
        method: "GET",
        headers: { "x-figma-token": TOKEN, accept: "application/json" },
        body: undefined,
        json: undefined,
      },
    ]);
  });

  it("returns the key it asked for and the file name Figma answered with", async () => {
    const { figma } = setup([{ status: 200, json: fileMetaBody }]);

    await expect(figma.getFile({ fileKey: "AbCdEf123" })).resolves.toEqual({
      key: "AbCdEf123",
      name: "Homepage",
    });
  });

  it("reports a missing file with the wording design reviews show", async () => {
    const { scripted, figma } = setup([
      { status: 404, json: { status: 404, err: "Not found" } },
    ]);

    const error = await capture(figma.getFile({ fileKey: "MissingKey99" }));

    expect(error.message).toBe(
      'Figma file "MissingKey99" was not found. Check the link and token access.',
    );
    expect(error).toMatchObject({
      name: "FigmaClientError",
      service: "figma",
      status: 404,
      outcome: "not_performed",
      retryable: false,
    });
    expect(scripted.requests).toHaveLength(1);
  });

  it.each([
    { status: 403, err: "Forbidden" },
    { status: 401, err: "Invalid token" },
  ])(
    "says the token cannot open the file when Figma answers $status",
    async ({ status, err }) => {
      const { scripted, figma } = setup([{ status, json: { status, err } }]);

      const error = await capture(figma.getFile({ fileKey: "AbCdEf123" }));

      expect(error.message).toBe(
        `Figma deep-link request failed (${status}): ${err}. The access token cannot open file "AbCdEf123". Check that FIGMA_ACCESS_TOKEN has not expired, has the file_metadata:read scope and belongs to an account that can view the file.`,
      );
      expect(error).toMatchObject({
        status,
        outcome: "not_performed",
        retryable: false,
      });
      expect(scripted.requests).toHaveLength(1);
    },
  );

  it("passes on Figma's explanation of any other refusal", async () => {
    const { scripted, figma } = setup([
      { status: 400, json: { status: 400, err: "Invalid file key" } },
    ]);

    const error = await capture(figma.getFile({ fileKey: "AbCdEf123" }));

    expect(error.message).toBe(
      "Figma deep-link request failed (400): Invalid file key",
    );
    expect(error).toMatchObject({
      status: 400,
      outcome: "not_performed",
      retryable: false,
    });
    expect(scripted.requests).toHaveLength(1);
  });

  it("reads the explanation from Figma's other documented error shape", async () => {
    const { figma } = setup([
      {
        status: 400,
        json: { error: true, status: 400, message: "Bad request" },
      },
    ]);

    const error = await capture(figma.getFile({ fileKey: "AbCdEf123" }));

    expect(error.message).toBe(
      "Figma deep-link request failed (400): Bad request",
    );
  });

  it("waits the Retry-After Figma sends with a 429, then asks again", async () => {
    const { scripted, waits, figma } = setup([
      {
        status: 429,
        headers: { "retry-after": "2" },
        json: { status: 429, err: "Rate limit exceeded" },
      },
      { status: 200, json: fileMetaBody },
    ]);

    await expect(figma.getFile({ fileKey: "AbCdEf123" })).resolves.toEqual({
      key: "AbCdEf123",
      name: "Homepage",
    });
    expect(waits).toEqual([2_000]);
    expect(scripted.requests).toHaveLength(2);
  });

  it("does not hold the request open for a long Retry-After, and says how long to wait", async () => {
    const { scripted, waits, figma } = setup([
      {
        status: 429,
        headers: { "retry-after": "60" },
        json: { status: 429, err: "Rate limit exceeded" },
      },
    ]);

    const error = await capture(figma.getFile({ fileKey: "AbCdEf123" }));

    expect(error.message).toBe(
      "Figma deep-link request failed (429): Rate limit exceeded. Figma asks to wait 60 seconds before trying again.",
    );
    expect(error).toMatchObject({
      status: 429,
      outcome: "not_performed",
      retryable: false,
      retryAfterSeconds: 60,
    });
    expect(waits).toEqual([]);
    expect(scripted.requests).toHaveLength(1);
  });

  it("retries the read through server errors and a dropped connection", async () => {
    const { scripted, figma } = setup([
      { status: 500, json: { status: 500, err: "Internal server error" } },
      new TypeError("fetch failed"),
      { status: 200, json: fileMetaBody },
    ]);

    await expect(figma.getFile({ fileKey: "AbCdEf123" })).resolves.toEqual({
      key: "AbCdEf123",
      name: "Homepage",
    });
    expect(scripted.requests).toHaveLength(3);
    expect(
      scripted.requests.every(
        (request) =>
          request.method === "GET" &&
          request.url === "https://api.figma.com/v1/files/AbCdEf123/meta",
      ),
    ).toBe(true);
  });

  it("gives up after three attempts when Figma keeps failing", async () => {
    const { scripted, figma } = setup([
      { status: 500, json: { status: 500, err: "Internal server error" } },
      { status: 503, text: "Service Unavailable" },
      { status: 500, json: { status: 500, err: "Internal server error" } },
    ]);

    const error = await capture(figma.getFile({ fileKey: "AbCdEf123" }));

    expect(error.message).toBe(
      "Figma deep-link request failed (500): Internal server error",
    );
    // A read changes nothing at Figma, so even a 5xx leaves no doubt.
    expect(error).toMatchObject({
      status: 500,
      outcome: "not_performed",
      retryable: true,
    });
    expect(scripted.requests).toHaveLength(3);
    expect(scripted.remaining()).toBe(0);
  });

  it("reports Figma as unreachable when every attempt fails in transport", async () => {
    const { scripted, figma } = setup([
      new TypeError("fetch failed"),
      new TypeError("fetch failed"),
      new TypeError("fetch failed"),
    ]);

    const error = await capture(figma.getFile({ fileKey: "AbCdEf123" }));

    expect(error.message).toBe("Figma deep-link could not be reached");
    expect(error).toMatchObject({ outcome: "not_performed", retryable: true });
    expect(error.status).toBeUndefined();
    expect(error.cause).toBeInstanceOf(TypeError);
    expect(scripted.requests).toHaveLength(3);
  });

  it.each([
    ["an empty object", { json: {} }],
    ["a file without a name", { json: { file: { folder_name: "Website" } } }],
    ["a name that is not text", { json: { file: { name: 42 } } }],
    ["a blank name", { json: { file: { name: "  " } } }],
    ["a top-level name, as GET file returns", { json: { name: "Homepage" } }],
    ["a body that is not JSON", { text: "<html>ok</html>" }],
    ["no body", {}],
  ])("refuses a success answer with %s", async (_label, body) => {
    const { scripted, figma } = setup([{ status: 200, ...body }]);

    const error = await capture(figma.getFile({ fileKey: "AbCdEf123" }));

    expect(error.message).toBe(
      'Figma answered without a name for file "AbCdEf123".',
    );
    expect(error).toMatchObject({ outcome: "not_performed", retryable: false });
    expect(scripted.requests).toHaveLength(1);
  });

  it.each([
    [{ status: 403, err: "Forbidden" }, "Forbidden"],
    [{ error: true, status: 404, message: "Not found" }, "Not found"],
    [{ error: true, status: 500 }, "no explanation given"],
  ])(
    "treats an error reported inside a success answer as a failure",
    async (json, explanation) => {
      const { scripted, figma } = setup([
        { status: 200, json: { ...json, file: { name: "Homepage" } } },
      ]);

      const error = await capture(figma.getFile({ fileKey: "AbCdEf123" }));

      expect(error.message).toBe(`Figma reported an error: ${explanation}`);
      expect(error).toMatchObject({
        outcome: "not_performed",
        retryable: false,
      });
      expect(scripted.requests).toHaveLength(1);
    },
  );

  it("accepts a success answer that carries Figma's empty error markers", async () => {
    const { figma } = setup([
      { status: 200, json: { ...fileMetaBody, err: null, error: false } },
    ]);

    await expect(figma.getFile({ fileKey: "AbCdEf123" })).resolves.toEqual({
      key: "AbCdEf123",
      name: "Homepage",
    });
  });

  it.each([
    "",
    "../me",
    "AbCdEf123/meta",
    "AbCdEf123?branch_data=true",
    "AbCdEf123#frame",
    "Ab Cd",
    "AbCdEf123\n",
    "a".repeat(129),
  ])("sends nothing for the file key %j", async (fileKey) => {
    const { scripted, figma } = setup([]);

    const error = await capture(figma.getFile({ fileKey }));

    expect(error.message).toBe(
      "That is not a Figma file key. Use the key from a figma.com file or design link.",
    );
    expect(error).toMatchObject({ outcome: "not_performed", retryable: false });
    expect(scripted.requests).toHaveLength(0);
  });

  it.each(["test\r\ntoken", "test\ntoken", "test\u0000token", "tëst-tøken-☃"])(
    "sends nothing when the token cannot travel in a header (%j)",
    async (token) => {
      const scripted = createScriptedFetch([]);
      const figma = createFigmaHttpClient(
        { FIGMA_ACCESS_TOKEN: token },
        { fetch: scripted.fetch, sleep: noSleep },
      );

      const error = await capture(figma.getFile({ fileKey: "AbCdEf123" }));

      expect(error.message).toBe(
        "FIGMA_ACCESS_TOKEN contains a line break or another character that cannot be sent in a request header. Paste the token again.",
      );
      expect(error.message).not.toContain(token);
      expect(scripted.requests).toHaveLength(0);
    },
  );
});

describe("Figma HTTP client credentials", () => {
  const echo = `Token ${TOKEN} is not allowed`;

  const failures: Array<[string, ScriptedStep[]]> = [
    ["a missing file", [{ status: 404, json: { status: 404, err: echo } }]],
    ["a refused token", [{ status: 403, json: { status: 403, err: echo } }]],
    ["a bad request", [{ status: 400, json: { status: 400, err: echo } }]],
    [
      "a long rate limit",
      [
        {
          status: 429,
          headers: { "retry-after": "60" },
          json: { status: 429, err: echo },
        },
      ],
    ],
    [
      "a server error",
      Array.from({ length: 3 }, () => ({
        status: 500,
        json: { status: 500, err: echo },
      })),
    ],
    [
      "a transport failure",
      Array.from({ length: 3 }, () => new TypeError("fetch failed")),
    ],
    ["a malformed success", [{ status: 200, json: { file: {} } }]],
    [
      "an error inside a success",
      [{ status: 200, json: { status: 403, err: echo } }],
    ],
  ];

  it.each(failures)(
    "keeps the token out of the message for %s",
    async (_label, steps) => {
      const file = setup(steps);
      const fileError = await capture(
        file.figma.getFile({ fileKey: "AbCdEf123" }),
      );
      expect(fileError.message).not.toContain(TOKEN);

      const me = setup(steps);
      const meError = await capture(verifyFigmaConnection(config, me.deps));
      expect(meError.message).not.toContain(TOKEN);
    },
  );

  it("redacts a token Figma echoes back", async () => {
    const { figma } = setup([
      { status: 400, json: { status: 400, err: echo } },
    ]);

    const error = await capture(figma.getFile({ fileKey: "AbCdEf123" }));

    expect(error.message).toBe(
      "Figma deep-link request failed (400): Token [redacted] is not allowed",
    );
  });
});

describe("verifyFigmaConnection", () => {
  it("makes one read of the current user and returns the account email", async () => {
    const { scripted, deps } = setup([{ status: 200, json: meBody }]);

    await expect(verifyFigmaConnection(config, deps)).resolves.toEqual({
      account: "dana@example.test",
    });
    expect(scripted.requests).toEqual([
      {
        url: "https://api.figma.com/v1/me",
        method: "GET",
        headers: { "x-figma-token": TOKEN, accept: "application/json" },
        body: undefined,
        json: undefined,
      },
    ]);
  });

  it("falls back to the user's name when Figma sends no email", async () => {
    const { deps } = setup([
      { status: 200, json: { ...meBody, email: undefined } },
    ]);

    await expect(verifyFigmaConnection(config, deps)).resolves.toEqual({
      account: "Dana Designer",
    });
  });

  it("explains what the token needs when Figma refuses it", async () => {
    const { scripted, deps } = setup([
      { status: 403, json: { status: 403, err: "Invalid token" } },
    ]);

    const error = await capture(verifyFigmaConnection(config, deps));

    expect(error.message).toBe(
      "Figma deep-link request failed (403): Invalid token. Check that FIGMA_ACCESS_TOKEN is a personal access token that has not expired and has the current_user:read scope. A plan access token cannot read its account.",
    );
    expect(error).toMatchObject({
      status: 403,
      outcome: "not_performed",
      retryable: false,
    });
    expect(scripted.requests).toHaveLength(1);
  });

  it.each([
    ["an empty object", { json: {} }],
    ["a blank email and name", { json: { id: "1001", email: " ", handle: "" } }],
    ["an email that is not text", { json: { id: "1001", email: 7 } }],
    ["a body that is not JSON", { text: "ok" }],
  ])("refuses a success answer with %s", async (_label, body) => {
    const { scripted, deps } = setup([{ status: 200, ...body }]);

    const error = await capture(verifyFigmaConnection(config, deps));

    expect(error.message).toBe(
      "Figma answered without an account email or name.",
    );
    expect(scripted.requests).toHaveLength(1);
  });

  it("retries the read when Figma is briefly unavailable", async () => {
    const { scripted, deps } = setup([
      { status: 503, text: "Service Unavailable" },
      { status: 200, json: meBody },
    ]);

    await expect(verifyFigmaConnection(config, deps)).resolves.toEqual({
      account: "dana@example.test",
    });
    expect(scripted.requests).toHaveLength(2);
    expect(scripted.requests.every((request) => request.method === "GET")).toBe(
      true,
    );
  });
});

describe("getFigmaClient", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("fails closed and sends nothing while Figma is not connected", async () => {
    const scripted = createScriptedFetch([]);
    vi.stubGlobal("fetch", scripted.fetch);
    vi.stubEnv("FIGMA_ACCESS_TOKEN", "");

    const attempt = getFigmaClient().getFile({ fileKey: "AbCdEf123" });

    await expect(attempt).rejects.toBeInstanceOf(IntegrationNotConfiguredError);
    await expect(attempt).rejects.toMatchObject({
      service: "figma",
      missing: ["FIGMA_ACCESS_TOKEN"],
      outcome: "not_performed",
      message:
        "Figma deep-link is not connected. Set FIGMA_ACCESS_TOKEN in the server environment.",
    });
    expect(scripted.requests).toHaveLength(0);
  });

  it("returns the HTTP adapter once the token is set", async () => {
    const scripted = createScriptedFetch([{ status: 200, json: fileMetaBody }]);
    vi.stubGlobal("fetch", scripted.fetch);
    vi.stubEnv("FIGMA_ACCESS_TOKEN", TOKEN);

    await expect(
      getFigmaClient().getFile({ fileKey: "AbCdEf123" }),
    ).resolves.toEqual({ key: "AbCdEf123", name: "Homepage" });
    expect(scripted.requests).toHaveLength(1);
    expect(scripted.requests[0]).toMatchObject({
      url: "https://api.figma.com/v1/files/AbCdEf123/meta",
      method: "GET",
      headers: { "x-figma-token": TOKEN },
    });
  });

  it("holds no seeded demo file and reads the environment on every call", async () => {
    const scripted = createScriptedFetch([
      { status: 404, json: { status: 404, err: "Not found" } },
    ]);
    vi.stubGlobal("fetch", scripted.fetch);

    vi.stubEnv("FIGMA_ACCESS_TOKEN", "");
    await expect(
      getFigmaClient().getFile({ fileKey: "AbCdEf123" }),
    ).rejects.toBeInstanceOf(IntegrationNotConfiguredError);

    vi.stubEnv("FIGMA_ACCESS_TOKEN", TOKEN);
    await expect(
      getFigmaClient().getFile({ fileKey: "AbCdEf123" }),
    ).rejects.toThrow(
      'Figma file "AbCdEf123" was not found. Check the link and token access.',
    );
    expect(scripted.requests).toHaveLength(1);
  });
});
