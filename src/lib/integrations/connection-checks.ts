import { resolveOperatorApiAccess } from "@/lib/auth/operator-api-access";
import type { AuthSession } from "@/lib/auth/session-context";
import { verifyResendConnection } from "@/lib/email/resend-http-client";
import { verifyFigmaConnection } from "@/lib/figma/figma-http-client";
import { verifyGitHubConnection } from "@/lib/github/github-http-client";
import { verifyLinearConnection } from "@/lib/linear/linear-http-client";
import { verifyMondayConnection } from "@/lib/monday-sync/monday-http-client";
import { verifyOpenAiConnection } from "@/lib/rag/openai-embedding-client";
import { verifySlackConnection } from "@/lib/slack/slack-http-client";
import { verifyStripeConnection } from "@/lib/stripe/stripe-http-client";
import { IntegrationError, IntegrationNotConfiguredError } from "./errors";
import { sanitizeProviderText, type IntegrationFetch } from "./http";
import {
  INTEGRATION_IDS,
  INTEGRATIONS,
  notConfiguredError,
  readIntegration,
  type EnvSource,
  type IntegrationId,
  type IntegrationValues,
} from "./registry";

/**
 * Runs one service's read-only identity call so an Agent operator can see
 * the account a credential reaches. It sends, creates and bills nothing.
 */

export type ConnectionCheckDeps = {
  env?: EnvSource;
  fetch?: IntegrationFetch;
  sleep?: (ms: number) => Promise<void>;
};

type ConnectionTest<Id extends IntegrationId> = {
  verify: (
    config: IntegrationValues<Id>,
    deps: Pick<ConnectionCheckDeps, "fetch" | "sleep">,
  ) => Promise<{ account: string }>;
  /** The credential, removed from anything shown even if an adapter echoed it. */
  secret: keyof IntegrationValues<Id> & string;
};

type TestableIntegrationId =
  | "resend"
  | "stripe"
  | "slack"
  | "github"
  | "linear"
  | "monday"
  | "figma"
  | "openai";

// Exa bills every call, and a webhook signing secret can only be checked
// against a signed event, so those services have no test.
const CONNECTION_TESTS: { [Id in TestableIntegrationId]: ConnectionTest<Id> } = {
  resend: { verify: verifyResendConnection, secret: "RESEND_API_KEY" },
  stripe: { verify: verifyStripeConnection, secret: "STRIPE_SECRET_KEY" },
  slack: { verify: verifySlackConnection, secret: "SLACK_BOT_TOKEN" },
  github: { verify: verifyGitHubConnection, secret: "AGENCYOS_GITHUB_TOKEN" },
  linear: { verify: verifyLinearConnection, secret: "LINEAR_API_KEY" },
  monday: { verify: verifyMondayConnection, secret: "MONDAY_API_TOKEN" },
  figma: { verify: verifyFigmaConnection, secret: "FIGMA_ACCESS_TOKEN" },
  openai: { verify: verifyOpenAiConnection, secret: "OPENAI_API_KEY" },
};

export const isIntegrationId = (value: string): value is IntegrationId =>
  INTEGRATION_IDS.some((id) => id === value);

export const hasConnectionTest = (
  id: IntegrationId,
): id is TestableIntegrationId => id in CONNECTION_TESTS;

export type ConnectionCheckResult =
  | { status: "connected"; account: string }
  | { status: "failed"; message: string };

/**
 * Throws IntegrationNotConfiguredError before any request when the service is
 * not connected. A refusal or an unreadable answer from the service comes
 * back as `failed` with the adapter's message; anything else is rethrown.
 */
export const checkConnection = async <Id extends TestableIntegrationId>(
  id: Id,
  deps: ConnectionCheckDeps = {},
): Promise<ConnectionCheckResult> => {
  const env = deps.env ?? process.env;
  const read = readIntegration(id, env);
  if (!read.configured) {
    throw notConfiguredError(id, env);
  }

  const test: ConnectionTest<Id> = CONNECTION_TESTS[id];
  const secrets = [read.values[test.secret] as string];
  try {
    const { account } = await test.verify(read.values, {
      fetch: deps.fetch,
      sleep: deps.sleep,
    });
    return { status: "connected", account: sanitizeProviderText(account, secrets) };
  } catch (error) {
    if (error instanceof IntegrationError) {
      return {
        status: "failed",
        message: sanitizeProviderText(error.message, secrets),
      };
    }
    throw error;
  }
};

type ErrorBody = { error: string };

export type ConnectionCheckApiResult =
  | { status: 200; body: { account: string } }
  | { status: 400 | 401 | 403 | 404 | 502 | 503; body: ErrorBody };

/** Refuses anyone but an Agent operator before reading any configuration. */
export const handleConnectionCheck = async (
  input: { session: AuthSession; integrationId: string } & ConnectionCheckDeps,
): Promise<ConnectionCheckApiResult> => {
  const access = resolveOperatorApiAccess(input.session);
  switch (access.status) {
    case "unauthenticated":
      return { status: 401, body: { error: "Unauthorized" } };
    case "forbidden":
      return { status: 403, body: { error: "Forbidden" } };
    case "allow":
      break;
    default: {
      const _exhaustive: never = access;
      return _exhaustive;
    }
  }

  const { integrationId } = input;
  if (!isIntegrationId(integrationId)) {
    return { status: 404, body: { error: "Service not found" } };
  }
  if (!hasConnectionTest(integrationId)) {
    return {
      status: 400,
      body: {
        error: `${INTEGRATIONS[integrationId].label} has no connection test.`,
      },
    };
  }

  let result: ConnectionCheckResult;
  try {
    result = await checkConnection(integrationId, {
      env: input.env,
      fetch: input.fetch,
      sleep: input.sleep,
    });
  } catch (error) {
    if (error instanceof IntegrationNotConfiguredError) {
      return { status: 503, body: { error: error.message } };
    }
    throw error;
  }
  return result.status === "connected"
    ? { status: 200, body: { account: result.account } }
    : { status: 502, body: { error: result.message } };
};
