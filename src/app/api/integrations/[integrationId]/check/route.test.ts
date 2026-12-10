import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { auth } from "@/auth";
import type { AuthSession } from "@/lib/auth/session-context";
import { createScriptedFetch, type ScriptedFetch } from "@/lib/integrations/testing/scripted-fetch";

vi.mock("@/auth", () => ({ auth: vi.fn() }));

import { POST } from "./route";

const TOKEN = "xoxb-placeholder-not-real";
const sessions: Record<string, AuthSession> = {
  operator: { user: { id: "user-operator", role: "agent-operator", tenantId: "tenant-default" } },
  client: { user: { id: "user-client", role: "client", tenantId: "tenant-default" } },
};

const check = (integrationId: string) =>
  POST(new Request(`http://localhost/api/integrations/${integrationId}/check`, { method: "POST" }), {
    params: Promise.resolve({ integrationId }),
  });

const signIn = (session: AuthSession) => {
  vi.mocked(auth as unknown as () => Promise<AuthSession>).mockResolvedValue(session);
};

let scripted: ScriptedFetch;

const scriptFetch = (steps: Parameters<typeof createScriptedFetch>[0]) => {
  scripted = createScriptedFetch(steps);
  vi.stubGlobal("fetch", scripted.fetch);
};

describe("POST /api/integrations/:integrationId/check", () => {
  beforeEach(() => {
    vi.stubEnv("SLACK_BOT_TOKEN", TOKEN);
    scriptFetch([]);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it.each([
    ["an anonymous visitor", null, 401],
    ["a Client", sessions.client!, 403],
  ] as const)("refuses %s and calls nothing", async (_who, session, status) => {
    signIn(session);

    const response = await check("slack");

    expect(response.status).toBe(status);
    expect(scripted.requests).toEqual([]);
  });

  it("tests a connected service for an operator without returning the token", async () => {
    signIn(sessions.operator!);
    scriptFetch([{ json: { ok: true, user: "agencyos", team: "Synthetic Workspace" } }]);

    const response = await check("slack");
    const text = await response.text();

    expect(response.status).toBe(200);
    expect(JSON.parse(text)).toEqual({ account: "agencyos in Synthetic Workspace" });
    expect(text).not.toContain(TOKEN);
    expect(scripted.requests).toHaveLength(1);
    expect(scripted.requests[0]?.url).toBe("https://slack.com/api/auth.test");
  });

  it("never calls a service that is not connected", async () => {
    signIn(sessions.operator!);

    const response = await check("figma");

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: "Figma deep-link is not connected. Set FIGMA_ACCESS_TOKEN in the server environment.",
    });
    expect(scripted.requests).toEqual([]);
  });

  it("shows the adapter's message without the token when Slack refuses it", async () => {
    signIn(sessions.operator!);
    scriptFetch([{ json: { ok: false, error: "invalid_auth" } }]);

    const response = await check("slack");
    const text = await response.text();

    expect(response.status).toBe(502);
    expect(text).toContain("invalid_auth");
    expect(text).not.toContain(TOKEN);
  });
});
