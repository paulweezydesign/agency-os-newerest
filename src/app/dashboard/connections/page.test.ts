import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { auth } from "@/auth";
import type { AuthSession } from "@/lib/auth/session-context";

vi.mock("@/auth", () => ({ auth: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`redirect:${to}`);
  }),
}));

import { describeCheckResponse } from "./connection-test-button";
import ConnectionsPage from "./page";

const signIn = (session: AuthSession) => {
  vi.mocked(auth as unknown as () => Promise<AuthSession>).mockResolvedValue(session);
};

const operator: AuthSession = {
  user: { id: "user-operator", role: "agent-operator", tenantId: "tenant-default" },
};

const render = async () => renderToStaticMarkup(await ConnectionsPage());

// The card of one service, from its heading to the next card.
const cardOf = (html: string, label: string) => {
  const start = html.indexOf(`>${label}</h2>`);
  expect(start).toBeGreaterThan(-1);
  const end = html.indexOf("</li>", start);
  return html.slice(start, end);
};

describe("connections page", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    ["an anonymous visitor", null],
    ["a Client", { user: { id: "user-client", role: "client", tenantId: "tenant-default" } }],
  ] as const)("sends %s to sign in", async (_who, session) => {
    signIn(session);

    await expect(render()).rejects.toThrow("redirect:/signin");
  });

  it("lists every service with what it is for and the variables still missing", async () => {
    signIn(operator);

    const html = await render();

    expect(html.match(/<li\b/g)).toHaveLength(12);
    const stripe = cardOf(html, "Deposits (Stripe Checkout)");
    expect(stripe).toContain("Creates the Checkout link for an approved Deposit.");
    expect(stripe).toContain("Not connected");
    expect(stripe).toContain("Still to set: ");
    expect(stripe).toContain("AGENCYOS_APP_URL (or AUTH_URL)");
    expect(html).toContain("takes effect after the server restarts or redeploys");
    expect(html).not.toContain("Test connection");
  });

  it("shows a connected service without its value and offers a test only where one exists", async () => {
    signIn(operator);
    vi.stubEnv("SLACK_BOT_TOKEN", "xoxb-placeholder-not-real");
    vi.stubEnv("SLACK_CHANNEL", "#placeholder-channel");
    vi.stubEnv("EXA_API_KEY", "exa-placeholder-not-real");
    vi.stubEnv("LINEAR_WEBHOOK_SECRET", "linear-placeholder-not-real");

    const html = await render();

    const slack = cardOf(html, "Notifications (Slack)");
    expect(slack).toContain("Connected");
    expect(slack).not.toContain("Not connected");
    expect(slack).not.toContain("Still to set");
    expect(slack).toContain("Test connection");
    expect(cardOf(html, "Web research (Exa)")).toContain("No connection test");
    expect(cardOf(html, "Linear webhook")).toContain("No connection test");
    expect(html.match(/Test connection/g)).toHaveLength(1);
    for (const value of [
      "xoxb-placeholder-not-real",
      "#placeholder-channel",
      "exa-placeholder-not-real",
      "linear-placeholder-not-real",
    ]) {
      expect(html).not.toContain(value);
    }
  });
});

describe("describeCheckResponse", () => {
  it("shows the account a passing test reached", () => {
    expect(describeCheckResponse(true, { account: "agencyos in Workspace" })).toEqual({
      ok: true,
      text: "Connected: agencyos in Workspace",
    });
  });

  it("shows the server's reason for a failed test", () => {
    expect(describeCheckResponse(false, { error: "Notifications (Slack) refused" })).toEqual({
      ok: false,
      text: "Notifications (Slack) refused",
    });
  });

  it("never reports success without an account", () => {
    expect(describeCheckResponse(true, null)).toEqual({
      ok: false,
      text: "The connection test did not finish. Try again.",
    });
  });
});
