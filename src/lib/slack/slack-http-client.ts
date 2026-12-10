import {
  integrationRequest,
  readString,
  sanitizeProviderText,
  type IntegrationFetch,
} from "@/lib/integrations/http";
import type { IntegrationValues } from "@/lib/integrations/registry";
import {
  SlackClientError,
  type SlackClient,
  type SlackClientErrorDetails,
} from "./slack-client";

export type SlackHttpClientDeps = {
  fetch?: IntegrationFetch;
  sleep?: (ms: number) => Promise<void>;
};

type SlackConfig = IntegrationValues<"slack">;

type SlackMethod = "chat.postMessage" | "auth.test";

type SlackCall = {
  method: "GET" | "POST";
  apiMethod: SlackMethod;
  body?: Record<string, unknown>;
};

type SlackResult = Record<string, unknown>;

// "all with URLs in the form https://slack.com/api/METHOD_FAMILY.method":
// https://docs.slack.dev/apis/web-api#basics
const SLACK_API_URL = "https://slack.com/api";

// A header field value (RFC 9110). fetch throws on a line break, and its error quotes the value.
const HEADER_VALUE = /^[\t\x20-\x7e\x80-\xff]+$/;

// Slack's error codes are short snake_case words, such as channel_not_found.
const ERROR_CODE = /^[a-z0-9_]{1,64}$/;

// A message timestamp such as "1503435956.000247".
const MESSAGE_TS = /^\d{1,20}\.\d{1,12}$/;

// A channel name (#agencyos-ops) or an ID (C0123456789): one word of at most 80 characters.
const CHANNEL = /^#?[^\s#<>&\x00-\x1f\x7f]{1,80}$/;

const TOKEN_ERRORS = new Set([
  "account_inactive",
  "invalid_auth",
  "not_allowed_token_type",
  "not_authed",
  "token_expired",
  "token_revoked",
]);

const CHANNEL_ERRORS = new Set(["channel_not_found", "not_in_channel"]);

// "It's possible some aspect of the operation succeeded before the error was raised":
// https://docs.slack.dev/reference/methods/chat.postMessage#errors
const AMBIGUOUS_ERRORS = new Set(["fatal_error", "internal_error"]);

const TRANSIENT_ERRORS = new Set([
  "rate_limited",
  "ratelimited",
  "request_timeout",
  "service_unavailable",
]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const readErrorCode = (json: unknown): string | undefined => {
  const code = readString(json, "error");
  return code !== undefined && ERROR_CODE.test(code) ? code : undefined;
};

// Provider text may already end a sentence, or end in the ellipsis of a cut-off explanation.
const sentence = (text: string): string =>
  /[.!?…]$/.test(text) ? text : `${text}.`;

const hintFor = (code: string | undefined): string | undefined => {
  if (code === undefined) return undefined;
  if (TOKEN_ERRORS.has(code)) {
    return "Check that SLACK_BOT_TOKEN is the current bot token of an installed Slack app.";
  }
  if (code === "missing_scope") {
    return "Give the Slack app the chat:write scope and reinstall it.";
  }
  if (CHANNEL_ERRORS.has(code)) {
    return "Check SLACK_CHANNEL, and invite the Slack app to that channel.";
  }
  return undefined;
};

const withHint = (message: string, code: string | undefined): string => {
  const hint = hintFor(code);
  return hint === undefined ? message : `${sentence(message)} ${hint}`;
};

const readToken = (config: SlackConfig): string => {
  const token = config.SLACK_BOT_TOKEN;
  if (!HEADER_VALUE.test(token)) {
    throw new SlackClientError(
      "SLACK_BOT_TOKEN contains a line break or another character that cannot be sent in a request header. Paste the token again.",
    );
  }
  return token;
};

const refusalError = (
  { method, apiMethod }: SlackCall,
  json: SlackResult,
  status: number,
): SlackClientError => {
  const code = readErrorCode(json);
  const message =
    code === undefined
      ? `Slack refused ${apiMethod} without saying why.`
      : withHint(`Slack refused ${apiMethod}: ${code}.`, code);
  return new SlackClientError(message, {
    status,
    code,
    // A read cannot have changed anything, whatever went wrong on Slack's side.
    outcome:
      method === "POST" && code !== undefined && AMBIGUOUS_ERRORS.has(code)
        ? "unknown"
        : "not_performed",
    retryable:
      code !== undefined &&
      (AMBIGUOUS_ERRORS.has(code) || TRANSIENT_ERRORS.has(code)),
  });
};

/**
 * Calls one Web API method. Slack answers most failures with HTTP 200 and
 * `ok: false`, so a 2xx is a success only when its body says `ok: true`:
 * https://docs.slack.dev/apis/web-api#responses
 */
const slackRequest = async (
  config: SlackConfig,
  deps: SlackHttpClientDeps,
  call: SlackCall,
): Promise<SlackResult> => {
  const token = readToken(config);
  // describeFailure runs just before createError for every HTTP failure, so
  // this holds the code of the attempt being reported.
  let failedCode: string | undefined;

  const response = await integrationRequest({
    service: "slack",
    method: call.method,
    url: `${SLACK_API_URL}/${call.apiMethod}`,
    // A JSON body needs the token in the Authorization header and an explicit content type:
    // https://docs.slack.dev/apis/web-api#posting_json
    headers:
      call.body === undefined
        ? { authorization: `Bearer ${token}` }
        : {
            authorization: `Bearer ${token}`,
            "content-type": "application/json; charset=utf-8",
          },
    body: call.body === undefined ? undefined : JSON.stringify(call.body),
    secrets: [token],
    describeFailure: (failed) => {
      failedCode = readErrorCode(failed.json);
      return failedCode;
    },
    createError: (message: string, details: SlackClientErrorDetails) => {
      const code = details.status === undefined ? undefined : failedCode;
      const waited =
        details.status === 429 && details.retryAfterSeconds !== undefined
          ? `${sentence(message)} Slack asks to wait ${details.retryAfterSeconds} seconds before trying again.`
          : message;
      return new SlackClientError(withHint(waited, code), { ...details, code });
    },
    fetch: deps.fetch,
    sleep: deps.sleep,
  });

  const json = response.json;
  if (!isRecord(json) || typeof json.ok !== "boolean") {
    // A write Slack accepted may have been carried out even when its answer is unreadable.
    throw new SlackClientError(
      call.method === "POST"
        ? `Slack accepted ${call.apiMethod} but its answer could not be read. Check the channel before posting again.`
        : `Slack answered ${call.apiMethod} without a result.`,
      {
        status: response.status,
        outcome: call.method === "POST" ? "unknown" : "not_performed",
      },
    );
  }
  if (!json.ok) {
    throw refusalError(call, json, response.status);
  }
  return json;
};

export const createSlackHttpClient = (
  config: SlackConfig,
  deps: SlackHttpClientDeps = {},
): SlackClient => ({
  postMessage: async ({ channel, text }) => {
    if (!CHANNEL.test(channel)) {
      throw new SlackClientError(
        "The Slack channel must be one channel name such as #agencyos-ops or a channel ID such as C0123456789. Check SLACK_CHANNEL.",
      );
    }
    if (text.trim().length === 0) {
      throw new SlackClientError("The Slack message has no text.");
    }

    // chat.postMessage has no idempotency key, so integrationRequest sends it once.
    // https://docs.slack.dev/reference/methods/chat.postMessage
    const result = await slackRequest(config, deps, {
      method: "POST",
      apiMethod: "chat.postMessage",
      body: { channel, text },
    });

    const ts = readString(result, "ts");
    if (ts === undefined || !MESSAGE_TS.test(ts)) {
      throw new SlackClientError(
        "Slack accepted the message but answered without its timestamp. Check the channel before posting again.",
        { outcome: "unknown" },
      );
    }
    return { ok: true, ts };
  },
});

const readName = (result: SlackResult, name: string, id: string) =>
  readString(result, name)?.trim() || readString(result, id)?.trim();

/**
 * Asks Slack who the token belongs to. Posts, creates and bills nothing.
 * auth.test takes no arguments, and a read method may be called with GET and
 * the token in the Authorization header:
 * https://docs.slack.dev/changelog/2017-10-keeping-up-with-the-jsons#auth
 */
export const verifySlackConnection = async (
  config: SlackConfig,
  deps: SlackHttpClientDeps = {},
): Promise<{ account: string }> => {
  // https://docs.slack.dev/reference/methods/auth.test
  const result = await slackRequest(config, deps, {
    method: "GET",
    apiMethod: "auth.test",
  });

  const user = readName(result, "user", "user_id");
  const team = readName(result, "team", "team_id");
  if (!user || !team) {
    throw new SlackClientError(
      "Slack answered auth.test without the bot user and workspace.",
    );
  }
  return {
    account: sanitizeProviderText(`${user} in ${team}`, [config.SLACK_BOT_TOKEN]),
  };
};
