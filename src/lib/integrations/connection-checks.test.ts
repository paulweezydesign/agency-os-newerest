import { describe, expect, it, vi } from "vitest";
import type { AuthSession } from "@/lib/auth/session-context";
import {
  checkConnection,
  handleConnectionCheck,
  hasConnectionTest,
  isIntegrationId,
} from "./connection-checks";
import { IntegrationNotConfiguredError } from "./errors";
import { INTEGRATION_IDS, type EnvSource } from "./registry";
import { createScriptedFetch, type ScriptedStep } from "./testing/scripted-fetch";

const noSleep = async () => undefined;

const operator: AuthSession = {
  user: { id: "user-operator", role: "agent-operator", tenantId: "tenant-default" },
};
const client: AuthSession = {
  user: { id: "user-client", role: "client", tenantId: "tenant-default" },
};

// Fails the test if anything reads the server configuration.
const untouchableEnv = (): EnvSource =>
  new Proxy({} as EnvSource, {
    get: (_target, name) => {
      throw new Error(`Configuration was read: ${String(name)}`);
    },
    has: (_target, name) => {
      throw new Error(`Configuration was read: ${String(name)}`);
    },
  });

type Case = {
  id: Parameters<typeof checkConnection>[0];
  env: EnvSource;
  secret: string;
  response: ScriptedStep;
  url: string;
  method: "GET" | "POST";
  account: string;
};

const cases: Case[] = [
  {
    id: "resend",
    env: { RESEND_API_KEY: "re_test-token", AGENCYOS_EMAIL_FROM: "ops@example.test" },
    secret: "re_test-token",
    response: { json: { data: [{ name: "example.test", status: "verified" }] } },
    url: "https://api.resend.com/domains",
    method: "GET",
    account: "example.test (verified)",
  },
  {
    id: "stripe",
    env: { STRIPE_SECRET_KEY: "sk_test_placeholder", AGENCYOS_APP_URL: "https://app.example.test" },
    secret: "sk_test_placeholder",
    response: {
      json: {
        id: "acct_1Placeholder",
        object: "account",
        settings: { dashboard: { display_name: "Synthetic Studio" } },
      },
    },
    url: "https://api.stripe.com/v1/account",
    method: "GET",
    account: "Synthetic Studio (acct_1Placeholder), test-mode secret key",
  },
  {
    id: "slack",
    env: { SLACK_BOT_TOKEN: "xoxb-placeholder-not-real" },
    secret: "xoxb-placeholder-not-real",
    response: { json: { ok: true, user: "agencyos", team: "Synthetic Workspace" } },
    url: "https://slack.com/api/auth.test",
    method: "GET",
    account: "agencyos in Synthetic Workspace",
  },
  {
    id: "github",
    env: { AGENCYOS_GITHUB_TOKEN: "github-test-token" },
    secret: "github-test-token",
    response: { json: { login: "octocat" } },
    url: "https://api.github.com/user",
    method: "GET",
    account: "octocat",
  },
  {
    id: "linear",
    env: { LINEAR_API_KEY: "lin_api_test-token", LINEAR_TEAM_ID: "team-placeholder" },
    secret: "lin_api_test-token",
    response: {
      json: {
        data: {
          viewer: { id: "user-1", name: "Alice", email: "alice@example.test" },
          team: { id: "team-placeholder", key: "ENG", name: "Engineering" },
        },
      },
    },
    url: "https://api.linear.app/graphql",
    method: "POST",
    account: "alice@example.test in team ENG",
  },
  {
    id: "monday",
    env: { MONDAY_API_TOKEN: "monday-test-token", MONDAY_BOARD_ID: "1234567890" },
    secret: "monday-test-token",
    response: {
      json: {
        data: {
          me: { name: "Dana", email: "dana@example.test" },
          boards: [
            {
              id: "1234567890",
              name: "Client delivery",
              columns: [{ id: "status", type: "status" }],
            },
          ],
        },
      },
    },
    url: "https://api.monday.com/v2",
    method: "POST",
    account: "dana@example.test on board Client delivery",
  },
  {
    id: "figma",
    env: { FIGMA_ACCESS_TOKEN: "figd_test-token" },
    secret: "figd_test-token",
    response: { json: { id: "1", handle: "Dana", email: "dana@example.test" } },
    url: "https://api.figma.com/v1/me",
    method: "GET",
    account: "dana@example.test",
  },
  {
    id: "openai",
    env: { OPENAI_API_KEY: "test-token" },
    secret: "test-token",
    response: {
      json: { id: "text-embedding-3-small", object: "model" },
      headers: { "openai-organization": "org-placeholder" },
    },
    url: "https://api.openai.com/v1/models/text-embedding-3-small",
    method: "GET",
    account: "org-placeholder",
  },
];

describe("connection tests", () => {
  it("cover every service except Exa and the webhook signing secrets", () => {
    expect(INTEGRATION_IDS.filter((id) => !hasConnectionTest(id))).toEqual([
      "stripeWebhook",
      "linearWebhook",
      "mondayWebhook",
      "exa",
    ]);
    expect(cases.map((testCase) => testCase.id).sort()).toEqual(
      INTEGRATION_IDS.filter(hasConnectionTest).sort(),
    );
  });

  it("knows only the registry's service ids", () => {
    expect(isIntegrationId("slack")).toBe(true);
    expect(isIntegrationId("constructor")).toBe(false);
    expect(isIntegrationId("toString")).toBe(false);
    expect(isIntegrationId("")).toBe(false);
  });
});

describe("checkConnection", () => {
  it.each(cases)(
    "$id: makes one read-only call with the configured values and returns the account",
    async ({ id, env, secret, response, url, method, account }) => {
      const scripted = createScriptedFetch([response]);

      const result = await checkConnection(id, { env, fetch: scripted.fetch, sleep: noSleep });

      expect(result).toEqual({ status: "connected", account });
      expect(scripted.requests).toHaveLength(1);
      expect(scripted.requests[0]).toMatchObject({ url, method });
      expect(JSON.stringify(scripted.requests[0]?.headers)).toContain(secret);
      expect(JSON.stringify(result)).not.toContain(secret);
    },
  );

  it.each(cases)(
    "$id: sends nothing and names the missing variables while not connected",
    async ({ id }) => {
      const scripted = createScriptedFetch([]);

      const error = await checkConnection(id, { env: {}, fetch: scripted.fetch }).catch(
        (caught: unknown) => caught,
      );

      expect(error).toBeInstanceOf(IntegrationNotConfiguredError);
      expect(scripted.requests).toEqual([]);
    },
  );

  it("returns the adapter's message when the service refuses the credential", async () => {
    const slack = cases.find((testCase) => testCase.id === "slack")!;
    const scripted = createScriptedFetch([
      { json: { ok: false, error: "invalid_auth" } },
    ]);

    const result = await checkConnection("slack", { env: slack.env, fetch: scripted.fetch });

    expect(result.status).toBe("failed");
    expect(result).toMatchObject({ message: expect.stringContaining("invalid_auth") });
    expect(JSON.stringify(result)).not.toContain(slack.secret);
  });

  it("reports a service that cannot be reached as failed", async () => {
    const github = cases.find((testCase) => testCase.id === "github")!;
    const offline = new TypeError("fetch failed");
    const scripted = createScriptedFetch([offline, offline, offline]);

    const result = await checkConnection("github", {
      env: github.env,
      fetch: scripted.fetch,
      sleep: noSleep,
    });

    expect(result).toEqual({
      status: "failed",
      message: "Pull requests (GitHub) could not be reached",
    });
  });

  it("reports a set but unusable variable by name, before any request", async () => {
    const scripted = createScriptedFetch([]);

    const result = await checkConnection("monday", {
      env: { MONDAY_API_TOKEN: "monday-test-token", MONDAY_BOARD_ID: "not-a-board" },
      fetch: scripted.fetch,
    });

    expect(result).toMatchObject({
      status: "failed",
      message: expect.stringContaining("MONDAY_BOARD_ID"),
    });
    expect(JSON.stringify(result)).not.toContain("not-a-board");
    expect(scripted.requests).toEqual([]);
  });

  it("removes the credential even when the service echoes it back", async () => {
    const scripted = createScriptedFetch([{ json: { login: "github-test-token" } }]);

    const result = await checkConnection("github", {
      env: { AGENCYOS_GITHUB_TOKEN: "github-test-token" },
      fetch: scripted.fetch,
    });

    expect(result).toEqual({ status: "connected", account: "[redacted]" });
  });

  it("rethrows a failure that did not come from the service, so it is never shown as a failed test", async () => {
    vi.resetModules();
    vi.doMock("@/lib/github/github-http-client", () => ({
      verifyGitHubConnection: async () => {
        throw new TypeError("Cannot read properties of undefined");
      },
    }));
    try {
      const isolated = await import("./connection-checks");

      await expect(
        isolated.checkConnection("github", {
          env: { AGENCYOS_GITHUB_TOKEN: "github-test-token" },
        }),
      ).rejects.toThrow(TypeError);
    } finally {
      vi.doUnmock("@/lib/github/github-http-client");
      vi.resetModules();
    }
  });
});

describe("handleConnectionCheck", () => {
  const slack = cases.find((testCase) => testCase.id === "slack")!;

  it.each([
    ["an anonymous visitor", null, 401, "Unauthorized"],
    ["a Client", client, 403, "Forbidden"],
  ] as const)(
    "refuses %s before reading any configuration",
    async (_who, session, status, error) => {
      const scripted = createScriptedFetch([]);

      const result = await handleConnectionCheck({
        session,
        integrationId: "slack",
        env: untouchableEnv(),
        fetch: scripted.fetch,
      });

      expect(result).toEqual({ status, body: { error } });
      expect(scripted.requests).toEqual([]);
    },
  );

  it("answers 404 for a service the registry does not know", async () => {
    const result = await handleConnectionCheck({
      session: operator,
      integrationId: "constructor",
      env: untouchableEnv(),
    });

    expect(result).toEqual({ status: 404, body: { error: "Service not found" } });
  });

  it("answers 400 for a connected service that has no test, and sends nothing", async () => {
    const scripted = createScriptedFetch([]);

    const result = await handleConnectionCheck({
      session: operator,
      integrationId: "exa",
      env: { EXA_API_KEY: "test-token" },
      fetch: scripted.fetch,
    });

    expect(result).toEqual({
      status: 400,
      body: { error: "Web research (Exa) has no connection test." },
    });
    expect(scripted.requests).toEqual([]);
  });

  it("answers 503 naming the missing variables and sends nothing while not connected", async () => {
    const scripted = createScriptedFetch([]);

    const result = await handleConnectionCheck({
      session: operator,
      integrationId: "slack",
      env: {},
      fetch: scripted.fetch,
    });

    expect(result).toEqual({
      status: 503,
      body: {
        error:
          "Notifications (Slack) is not connected. Set SLACK_BOT_TOKEN in the server environment.",
      },
    });
    expect(scripted.requests).toEqual([]);
  });

  it("returns the account it reached, and no configured value", async () => {
    const scripted = createScriptedFetch([slack.response]);
    const env = { ...slack.env, SLACK_CHANNEL: "#placeholder-channel" };

    const result = await handleConnectionCheck({
      session: operator,
      integrationId: "slack",
      env,
      fetch: scripted.fetch,
    });

    expect(result).toEqual({ status: 200, body: { account: slack.account } });
    for (const value of Object.values(env)) {
      expect(JSON.stringify(result)).not.toContain(value);
    }
  });

  it("answers 502 with the adapter's message when the service refuses", async () => {
    const scripted = createScriptedFetch([
      { status: 401, json: { message: "Bad credentials" } },
    ]);

    const result = await handleConnectionCheck({
      session: operator,
      integrationId: "github",
      env: { AGENCYOS_GITHUB_TOKEN: "github-test-token" },
      fetch: scripted.fetch,
    });

    expect(result.status).toBe(502);
    expect(result.body).toEqual({ error: expect.stringContaining("401") });
    expect(JSON.stringify(result)).not.toContain("github-test-token");
    expect(scripted.requests).toHaveLength(1);
  });
});
