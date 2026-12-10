import { afterEach, describe, expect, it, vi } from "vitest";
import { IntegrationNotConfiguredError } from "@/lib/integrations/errors";
import { integrationRequest } from "@/lib/integrations/http";
import {
  createScriptedFetch,
  type ScriptedStep,
} from "@/lib/integrations/testing/scripted-fetch";
import { getSlackClient } from "./get-slack-client";
import { SlackClientError } from "./slack-client";
import {
  createSlackHttpClient,
  verifySlackConnection,
} from "./slack-http-client";

// Wraps the real integrationRequest so a test can see the options it was given.
vi.mock("@/lib/integrations/http", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/integrations/http")>();
  return { ...actual, integrationRequest: vi.fn(actual.integrationRequest) };
});

const TOKEN = "test-token";
const config = { SLACK_BOT_TOKEN: TOKEN };
const message = { channel: "#agencyos-ops", text: "Budget alert 80% on project p1" };

// The "Response" example of chat.postMessage.
const postedBody = {
  ok: true,
  channel: "C123ABC456",
  ts: "1503435956.000247",
  message: {
    text: "Budget alert 80% on project p1",
    username: "ecto1",
    bot_id: "B123ABC456",
    type: "message",
    subtype: "bot_message",
    ts: "1503435956.000247",
  },
};

// "Success response when using a bot user token" of auth.test.
const authBody = {
  ok: true,
  url: "https://subarachnoid.slack.com/",
  team: "Subarachnoid Workspace",
  user: "bot",
  team_id: "T0G9PQBBK",
  user_id: "W23456789",
  bot_id: "BZYBOTHED",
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
  return { scripted, waits, deps, slack: createSlackHttpClient(config, deps) };
};

const capture = async (promise: Promise<unknown>): Promise<SlackClientError> => {
  try {
    await promise;
  } catch (error) {
    if (error instanceof SlackClientError) return error;
    throw error;
  }
  throw new Error("Expected the Slack call to fail");
};

describe("Slack HTTP client postMessage", () => {
  it("posts JSON to chat.postMessage with the bot token as a bearer token", async () => {
    const { scripted, slack } = setup([{ status: 200, json: postedBody }]);

    await slack.postMessage(message);

    expect(scripted.requests).toEqual([
      {
        url: "https://slack.com/api/chat.postMessage",
        method: "POST",
        headers: {
          authorization: `Bearer ${TOKEN}`,
          "content-type": "application/json; charset=utf-8",
        },
        body: '{"channel":"#agencyos-ops","text":"Budget alert 80% on project p1"}',
        json: { channel: "#agencyos-ops", text: "Budget alert 80% on project p1" },
      },
    ]);
  });

  it("returns the timestamp Slack gave the message", async () => {
    const { slack } = setup([{ status: 200, json: postedBody }]);

    await expect(slack.postMessage(message)).resolves.toEqual({
      ok: true,
      ts: "1503435956.000247",
    });
  });

  it("accepts a success that carries a warning", async () => {
    const { slack } = setup([
      { status: 200, json: { ...postedBody, warning: "message_truncated" } },
    ]);

    await expect(slack.postMessage(message)).resolves.toEqual({
      ok: true,
      ts: "1503435956.000247",
    });
  });

  it("does not send the free-form metadata, which Slack only accepts as event_type and event_payload", async () => {
    const { scripted, slack } = setup([{ status: 200, json: postedBody }]);

    await slack.postMessage({
      ...message,
      metadata: { projectId: "p1", threshold: 80 },
    });

    expect(scripted.requests[0]?.json).toEqual({
      channel: "#agencyos-ops",
      text: "Budget alert 80% on project p1",
    });
  });

  it("posts to a channel ID", async () => {
    const { scripted, slack } = setup([{ status: 200, json: postedBody }]);

    await slack.postMessage({ ...message, channel: "C0123456789" });

    expect(scripted.requests[0]?.json).toMatchObject({ channel: "C0123456789" });
  });

  it("turns ok: false inside a 200 into a refusal carrying Slack's error code", async () => {
    const { scripted, slack } = setup([
      { status: 200, json: { ok: false, error: "is_archived" } },
    ]);

    const error = await capture(slack.postMessage(message));

    expect(error.message).toBe("Slack refused chat.postMessage: is_archived.");
    expect(error).toMatchObject({
      name: "SlackClientError",
      service: "slack",
      status: 200,
      code: "is_archived",
      outcome: "not_performed",
      retryable: false,
    });
    expect(scripted.requests).toHaveLength(1);
  });

  it.each([
    ["channel_not_found", "Check SLACK_CHANNEL, and invite the Slack app to that channel."],
    ["not_in_channel", "Check SLACK_CHANNEL, and invite the Slack app to that channel."],
    ["invalid_auth", "Check that SLACK_BOT_TOKEN is the current bot token of an installed Slack app."],
    ["token_revoked", "Check that SLACK_BOT_TOKEN is the current bot token of an installed Slack app."],
    ["missing_scope", "Give the Slack app the chat:write scope and reinstall it."],
  ])("says what to fix when Slack answers %s", async (code, hint) => {
    const { slack } = setup([{ status: 200, json: { ok: false, error: code } }]);

    const error = await capture(slack.postMessage(message));

    expect(error.message).toBe(`Slack refused chat.postMessage: ${code}. ${hint}`);
    expect(error).toMatchObject({ code, outcome: "not_performed" });
  });

  it.each(["internal_error", "fatal_error"])(
    "reports %s as unknown, since Slack says part of the post may have happened",
    async (code) => {
      const { scripted, slack } = setup([{ status: 200, json: { ok: false, error: code } }]);

      const error = await capture(slack.postMessage(message));

      expect(error).toMatchObject({ code, outcome: "unknown", retryable: true });
      expect(scripted.requests).toHaveLength(1);
    },
  );

  it.each(["ratelimited", "service_unavailable"])(
    "reports %s inside a 200 as not performed and worth trying later, without retrying the post",
    async (code) => {
      const { scripted, slack } = setup([{ status: 200, json: { ok: false, error: code } }]);

      const error = await capture(slack.postMessage(message));

      expect(error).toMatchObject({ code, outcome: "not_performed", retryable: true });
      expect(scripted.requests).toHaveLength(1);
    },
  );

  it("reports ok: false without a usable error code", async () => {
    const { slack } = setup([
      { status: 200, json: { ok: false, error: "Not A <code>" } },
    ]);

    const error = await capture(slack.postMessage(message));

    expect(error.message).toBe("Slack refused chat.postMessage without saying why.");
    expect(error).toMatchObject({ outcome: "not_performed" });
    expect(error.code).toBeUndefined();
  });

  it("passes on the error code of a 4xx", async () => {
    const { scripted, slack } = setup([
      { status: 400, json: { ok: false, error: "invalid_arguments" } },
    ]);

    const error = await capture(slack.postMessage(message));

    expect(error.message).toBe(
      "Notifications (Slack) request failed (400): invalid_arguments",
    );
    expect(error).toMatchObject({
      status: 400,
      code: "invalid_arguments",
      outcome: "not_performed",
      retryable: false,
    });
    expect(scripted.requests).toHaveLength(1);
  });

  it("reports a 429 as not performed, says how long to wait and does not retry the post", async () => {
    const { scripted, waits, slack } = setup([
      {
        status: 429,
        headers: { "retry-after": "30" },
        json: { ok: false, error: "ratelimited" },
      },
    ]);

    const error = await capture(slack.postMessage(message));

    expect(error.message).toBe(
      "Notifications (Slack) request failed (429): ratelimited. Slack asks to wait 30 seconds before trying again.",
    );
    expect(error).toMatchObject({
      status: 429,
      code: "ratelimited",
      outcome: "not_performed",
      retryAfterSeconds: 30,
    });
    expect(waits).toEqual([]);
    expect(scripted.requests).toHaveLength(1);
  });

  it("sends the post exactly once on a 503, and reports it as unknown", async () => {
    const { scripted, waits, slack } = setup([
      { status: 503, text: "Service Unavailable" },
      { status: 200, json: postedBody },
    ]);

    const error = await capture(slack.postMessage(message));

    expect(error.message).toBe("Notifications (Slack) request failed (503)");
    expect(error).toMatchObject({ status: 503, outcome: "unknown" });
    expect(error.code).toBeUndefined();
    expect(scripted.requests).toHaveLength(1);
    expect(scripted.remaining()).toBe(1);
    expect(waits).toEqual([]);
  });

  it("reports a post that never answered as unknown, once", async () => {
    const { scripted, slack } = setup([
      new TypeError("fetch failed"),
      { status: 200, json: postedBody },
    ]);

    const error = await capture(slack.postMessage(message));

    expect(error.message).toBe("Notifications (Slack) could not be reached");
    expect(error).toMatchObject({ outcome: "unknown" });
    expect(error.status).toBeUndefined();
    expect(error.cause).toBeInstanceOf(TypeError);
    expect(scripted.requests).toHaveLength(1);
  });

  it.each([
    ["an empty object", { json: {} }],
    ["ok that is not a boolean", { json: { ok: "true", ts: "1503435956.000247" } }],
    ["an array", { json: [postedBody] }],
    ["a body that is not JSON", { text: "<html>ok</html>" }],
    ["no body", {}],
  ])("treats a success answer with %s as unknown", async (_label, body) => {
    const { scripted, slack } = setup([{ status: 200, ...body }]);

    const error = await capture(slack.postMessage(message));

    expect(error.message).toBe(
      "Slack accepted chat.postMessage but its answer could not be read. Check the channel before posting again.",
    );
    expect(error).toMatchObject({ status: 200, outcome: "unknown", retryable: false });
    expect(scripted.requests).toHaveLength(1);
  });

  it.each([
    ["no timestamp", { ok: true, channel: "C123ABC456" }],
    ["a timestamp that is not text", { ok: true, ts: 1503435956.000247 }],
    ["a malformed timestamp", { ok: true, ts: "yesterday" }],
  ])("treats ok: true with %s as unknown", async (_label, json) => {
    const { slack } = setup([{ status: 200, json }]);

    const error = await capture(slack.postMessage(message));

    expect(error.message).toBe(
      "Slack accepted the message but answered without its timestamp. Check the channel before posting again.",
    );
    expect(error.outcome).toBe("unknown");
  });

  it.each(["", "#", "agencyos ops", "#ops\n", "<!channel>", "a&b", "x".repeat(81)])(
    "sends nothing for the channel %j",
    async (channel) => {
      const { scripted, slack } = setup([]);

      const error = await capture(slack.postMessage({ ...message, channel }));

      expect(error.message).toBe(
        "The Slack channel must be one channel name such as #agencyos-ops or a channel ID such as C0123456789. Check SLACK_CHANNEL.",
      );
      expect(error.outcome).toBe("not_performed");
      expect(scripted.requests).toHaveLength(0);
    },
  );

  it.each(["", "   \n"])("sends nothing for the text %j", async (text) => {
    const { scripted, slack } = setup([]);

    const error = await capture(slack.postMessage({ ...message, text }));

    expect(error.message).toBe("The Slack message has no text.");
    expect(scripted.requests).toHaveLength(0);
  });

  it.each(["test\r\ntoken", "test\ntoken", "test\u0000token", "tëst-tøken-☃"])(
    "sends nothing when the token cannot travel in a header (%j)",
    async (token) => {
      const scripted = createScriptedFetch([]);
      const slack = createSlackHttpClient(
        { SLACK_BOT_TOKEN: token },
        { fetch: scripted.fetch },
      );

      const error = await capture(slack.postMessage(message));

      expect(error.message).toBe(
        "SLACK_BOT_TOKEN contains a line break or another character that cannot be sent in a request header. Paste the token again.",
      );
      expect(error.message).not.toContain(token);
      expect(scripted.requests).toHaveLength(0);
    },
  );
});

describe("Slack HTTP client credentials", () => {
  const echo = `token ${TOKEN} refused`;

  it("hands the token to integrationRequest as a secret on every call", async () => {
    const request = vi.mocked(integrationRequest);
    request.mockClear();
    const { deps, slack } = setup([
      { status: 200, json: postedBody },
      { status: 200, json: authBody },
    ]);

    await slack.postMessage(message);
    await verifySlackConnection(config, deps);

    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls.map(([options]) => options.secrets)).toEqual([
      [TOKEN],
      [TOKEN],
    ]);
  });

  const failures: Array<[string, ScriptedStep[]]> = [
    ["ok: false", [{ status: 200, json: { ok: false, error: "invalid_auth", detail: echo } }]],
    ["a 4xx", [{ status: 400, json: { ok: false, error: echo } }]],
    ["a 401 text body", [{ status: 401, text: echo }]],
    [
      "a 429",
      Array.from({ length: 3 }, () => ({
        status: 429,
        headers: { "retry-after": "60" },
        text: echo,
      })),
    ],
    ["a 5xx", Array.from({ length: 3 }, () => ({ status: 500, text: echo }))],
    ["a transport failure", Array.from({ length: 3 }, () => new TypeError(echo))],
    ["a malformed success", [{ status: 200, text: echo }]],
  ];

  it.each(failures)("keeps the token out of the message for %s", async (_label, steps) => {
    const post = setup(steps);
    const postError = await capture(post.slack.postMessage(message));
    expect(postError.message).not.toContain(TOKEN);

    const verify = setup(steps);
    const verifyError = await capture(verifySlackConnection(config, verify.deps));
    expect(verifyError.message).not.toContain(TOKEN);
  });
});

describe("verifySlackConnection", () => {
  it("makes one read of auth.test and names the bot user and workspace", async () => {
    const { scripted, deps } = setup([{ status: 200, json: authBody }]);

    await expect(verifySlackConnection(config, deps)).resolves.toEqual({
      account: "bot in Subarachnoid Workspace",
    });
    expect(scripted.requests).toEqual([
      {
        url: "https://slack.com/api/auth.test",
        method: "GET",
        headers: { authorization: `Bearer ${TOKEN}` },
        body: undefined,
        json: undefined,
      },
    ]);
  });

  it("falls back to the IDs when Slack sends no names", async () => {
    const { deps } = setup([
      { status: 200, json: { ok: true, team_id: "T0G9PQBBK", user_id: "W23456789" } },
    ]);

    await expect(verifySlackConnection(config, deps)).resolves.toEqual({
      account: "W23456789 in T0G9PQBBK",
    });
  });

  it("redacts the token if Slack's answer repeats it in a name", async () => {
    const { deps } = setup([
      { status: 200, json: { ...authBody, team: `Workspace ${TOKEN}` } },
    ]);

    await expect(verifySlackConnection(config, deps)).resolves.toEqual({
      account: "bot in Workspace [redacted]",
    });
  });

  it("reports a rejected token with a hint and does not retry", async () => {
    const { scripted, deps } = setup([
      { status: 200, json: { ok: false, error: "invalid_auth" } },
    ]);

    const error = await capture(verifySlackConnection(config, deps));

    expect(error.message).toBe(
      "Slack refused auth.test: invalid_auth. Check that SLACK_BOT_TOKEN is the current bot token of an installed Slack app.",
    );
    expect(error).toMatchObject({ code: "invalid_auth", outcome: "not_performed" });
    expect(scripted.requests).toHaveLength(1);
  });

  it.each(["internal_error", "fatal_error"])(
    "reports %s from auth.test as not performed, since a read changes nothing",
    async (code) => {
      const { deps } = setup([{ status: 200, json: { ok: false, error: code } }]);

      const error = await capture(verifySlackConnection(config, deps));

      expect(error).toMatchObject({ code, outcome: "not_performed" });
    },
  );

  it("retries the read through a 503 and a dropped connection", async () => {
    const { scripted, deps } = setup([
      { status: 503, text: "Service Unavailable" },
      new TypeError("fetch failed"),
      { status: 200, json: authBody },
    ]);

    await expect(verifySlackConnection(config, deps)).resolves.toEqual({
      account: "bot in Subarachnoid Workspace",
    });
    expect(scripted.requests).toHaveLength(3);
    expect(scripted.requests.every((request) => request.method === "GET")).toBe(true);
  });

  it("gives up after three attempts and reports the read as not performed", async () => {
    const { scripted, deps } = setup([
      { status: 500 },
      { status: 502 },
      { status: 503 },
    ]);

    const error = await capture(verifySlackConnection(config, deps));

    expect(error).toMatchObject({ status: 503, outcome: "not_performed", retryable: true });
    expect(scripted.requests).toHaveLength(3);
  });

  it.each([
    ["an empty object", { json: {} }],
    ["a body that is not JSON", { text: "ok" }],
  ])("refuses a success answer with %s", async (_label, body) => {
    const { deps } = setup([{ status: 200, ...body }]);

    const error = await capture(verifySlackConnection(config, deps));

    expect(error.message).toBe("Slack answered auth.test without a result.");
    expect(error.outcome).toBe("not_performed");
  });

  it.each([
    ["no user", { ok: true, team: "Subarachnoid Workspace" }],
    ["no workspace", { ok: true, user: "bot" }],
    ["blank names", { ok: true, user: " ", team: "" }],
  ])("refuses ok: true with %s", async (_label, json) => {
    const { deps } = setup([{ status: 200, json }]);

    const error = await capture(verifySlackConnection(config, deps));

    expect(error.message).toBe(
      "Slack answered auth.test without the bot user and workspace.",
    );
  });
});

describe("getSlackClient", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("fails closed and sends nothing while Slack is not connected", async () => {
    const scripted = createScriptedFetch([]);
    vi.stubGlobal("fetch", scripted.fetch);
    vi.stubEnv("SLACK_BOT_TOKEN", "");

    const attempt = getSlackClient().postMessage(message);

    await expect(attempt).rejects.toBeInstanceOf(IntegrationNotConfiguredError);
    await expect(attempt).rejects.toMatchObject({
      service: "slack",
      missing: ["SLACK_BOT_TOKEN"],
      outcome: "not_performed",
      message:
        "Notifications (Slack) is not connected. Set SLACK_BOT_TOKEN in the server environment.",
    });
    expect(scripted.requests).toHaveLength(0);
  });

  it("returns the HTTP adapter once the token is set", async () => {
    const scripted = createScriptedFetch([{ status: 200, json: postedBody }]);
    vi.stubGlobal("fetch", scripted.fetch);
    vi.stubEnv("SLACK_BOT_TOKEN", TOKEN);

    await expect(getSlackClient().postMessage(message)).resolves.toEqual({
      ok: true,
      ts: "1503435956.000247",
    });
    expect(scripted.requests).toHaveLength(1);
    expect(scripted.requests[0]).toMatchObject({
      url: "https://slack.com/api/chat.postMessage",
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}` },
    });
  });
});
