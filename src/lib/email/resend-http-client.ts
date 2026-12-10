import {
  bearerJsonHeaders,
  integrationRequest,
  readString,
  sanitizeProviderText,
  type IntegrationFetch,
  type IntegrationResponse,
} from "@/lib/integrations/http";
import type { IntegrationValues } from "@/lib/integrations/registry";
import {
  ResendClientError,
  type ResendClient,
  type ResendClientErrorDetails,
} from "./resend-client";

export type ResendHttpClientDeps = {
  fetch?: IntegrationFetch;
  sleep?: (ms: number) => Promise<void>;
};

type ResendConfig = IntegrationValues<"resend">;

// https://resend.com/docs/api-reference/introduction#base-url
const RESEND_API_URL = "https://api.resend.com";

// Resend answers 403 to a request without a User-Agent:
// https://resend.com/docs/api-reference/introduction#user-agent
const USER_AGENT = "integration-http/1.0";

const MAX_ADDRESS_LENGTH = 320;

// One mailbox, no display name, no list separators, whitespace or control characters.
const ADDRESS =
  /^[^\s\x00-\x1f\x7f@<>()[\]\\,;:"]+@[^\s\x00-\x1f\x7f@<>()[\]\\,;:"]+\.[^\s\x00-\x1f\x7f@<>()[\]\\,;:"]+$/;

// `Name <address>`, the form Resend documents for a friendly sender name.
const NAMED_ADDRESS = /^[^<>\x00-\x1f\x7f]*<([^<>]+)>$/;

// A header field value (RFC 9110). fetch throws on a line break, and its error quotes the value.
const HEADER_VALUE = /^[\t\x20-\x7e\x80-\xff]+$/;

// "Idempotency keys ... Have a maximum length of 256 characters."
const IDEMPOTENCY_KEY = /^[\x21-\x7e]{1,256}$/;

const EMAIL_ID = /^[\x21-\x7e]{1,256}$/;

const ERROR_NAME = /^[a-z0-9_]{1,64}$/;

// These last until midnight UTC or a plan change, so retrying cannot help:
// https://resend.com/docs/api-reference/rate-limit#email-quotas
const QUOTA_ERRORS = new Set(["daily_quota_exceeded", "monthly_quota_exceeded"]);

type Address = { header: string; mailbox: string };

const isMailbox = (value: string): boolean =>
  value.length <= MAX_ADDRESS_LENGTH && ADDRESS.test(value);

/** A configured sender or reply-to: a mailbox, or `Name <mailbox>`. */
const parseConfiguredAddress = (value: string): Address | null => {
  if (isMailbox(value)) {
    return { header: value, mailbox: value };
  }
  const mailbox = NAMED_ADDRESS.exec(value)?.[1]?.trim();
  return mailbox && isMailbox(mailbox) ? { header: value, mailbox } : null;
};

const unusableVariable = (name: string, expected: string): ResendClientError =>
  new ResendClientError(
    `${name} is set but cannot be used. Set it to ${expected}.`,
  );

type Settings = {
  apiKey: string;
  from: Address;
  replyTo?: string;
};

const readSettings = (config: ResendConfig): Settings => {
  const apiKey = config.RESEND_API_KEY;
  if (!HEADER_VALUE.test(apiKey)) {
    throw unusableVariable(
      "RESEND_API_KEY",
      "the API key exactly as Resend shows it, without line breaks",
    );
  }

  const from = parseConfiguredAddress(config.AGENCYOS_EMAIL_FROM);
  if (!from) {
    throw unusableVariable(
      "AGENCYOS_EMAIL_FROM",
      "one sender address, such as name@example.com or Name <name@example.com>",
    );
  }

  const replyToValue = config.AGENCYOS_EMAIL_REPLY_TO;
  if (replyToValue === undefined) {
    return { apiKey, from };
  }
  const replyTo = parseConfiguredAddress(replyToValue);
  if (!replyTo) {
    throw unusableVariable(
      "AGENCYOS_EMAIL_REPLY_TO",
      "one reply-to address, such as name@example.com",
    );
  }
  return { apiKey, from, replyTo: replyTo.header };
};

/** The recipient rule sendEmail applies, for checks made before anything is decided. */
export const isResendRecipient = (value: string): boolean => isMailbox(value.trim());

/** Throws the ResendClientError sendEmail would raise for settings that are set but unusable. */
export const checkResendSettings = (config: ResendConfig): void => {
  readSettings(config);
};

// Provider text may already end a sentence, or end in the ellipsis of a cut-off explanation.
const sentence = (text: string): string =>
  /[.!?…]$/.test(text) ? text : `${text}.`;

const toClientError = (
  message: string,
  details: ResendClientErrorDetails,
): ResendClientError => {
  if (details.code === "concurrent_idempotent_requests") {
    // Another request with this key is still running and may send the email.
    return new ResendClientError(message, {
      ...details,
      outcome: "unknown",
      retryable: true,
    });
  }
  if (details.code !== undefined && QUOTA_ERRORS.has(details.code)) {
    return new ResendClientError(message, { ...details, retryable: false });
  }
  if (details.status === 401 && details.code !== "restricted_api_key") {
    return new ResendClientError(
      `${sentence(message)} Check that RESEND_API_KEY is an active Resend API key.`,
      details,
    );
  }
  return new ResendClientError(message, details);
};

type ResendCall = {
  method: "GET" | "POST";
  path: string;
  body?: unknown;
  idempotencyKey?: string;
};

const resendRequest = async (
  settings: Settings,
  deps: ResendHttpClientDeps,
  call: ResendCall,
): Promise<IntegrationResponse> => {
  // Resend's error body is `{ statusCode, name, message }`; describeFailure runs
  // just before createError for every HTTP failure, so this holds that attempt's name.
  let errorName: string | undefined;
  // Only the last attempt's error is thrown. Once one attempt may have sent the
  // email, a later refusal (a 429, say) must not report the send as not performed.
  let mayHaveActed = false;

  return integrationRequest({
    service: "resend",
    method: call.method,
    url: `${RESEND_API_URL}${call.path}`,
    headers: {
      ...bearerJsonHeaders(settings.apiKey),
      "user-agent": USER_AGENT,
      ...(call.idempotencyKey === undefined
        ? {}
        : { "idempotency-key": call.idempotencyKey }),
    },
    body: call.body === undefined ? undefined : JSON.stringify(call.body),
    retry: call.idempotencyKey === undefined ? undefined : "safe",
    secrets: [settings.apiKey],
    describeFailure: (failed) => {
      const name = readString(failed.json, "name");
      errorName = name && ERROR_NAME.test(name) ? name : undefined;
      return readString(failed.json, "message");
    },
    createError: (message, details) => {
      const error = toClientError(message, {
        ...details,
        outcome: mayHaveActed ? "unknown" : details.outcome,
        code: details.status === undefined ? undefined : errorName,
      });
      mayHaveActed ||= error.outcome === "unknown";
      return error;
    },
    fetch: deps.fetch,
    sleep: deps.sleep,
  });
};

const nonBlank = (value: string): boolean => value.trim().length > 0;

export const createResendHttpClient = (
  config: ResendConfig,
  deps: ResendHttpClientDeps = {},
): ResendClient => ({
  sendEmail: async (email) => {
    const settings = readSettings(config);

    const to = email.to.trim();
    if (!isMailbox(to)) {
      throw new ResendClientError(
        `Invalid recipient: ${sanitizeProviderText(email.to)}. Expected one address such as name@example.com.`,
      );
    }
    if (!nonBlank(email.subject)) {
      throw new ResendClientError("The email has no subject.");
    }
    if (!nonBlank(email.body)) {
      throw new ResendClientError("The email has no body.");
    }
    if (
      email.idempotencyKey !== undefined &&
      !IDEMPOTENCY_KEY.test(email.idempotencyKey)
    ) {
      throw new ResendClientError(
        "The idempotency key must be 1 to 256 visible ASCII characters without spaces.",
      );
    }

    // https://resend.com/docs/api-reference/emails/send-email
    const response = await resendRequest(settings, deps, {
      method: "POST",
      path: "/emails",
      body: {
        from: settings.from.header,
        to: [to],
        subject: email.subject,
        text: email.body,
        ...(settings.replyTo === undefined
          ? {}
          : { reply_to: settings.replyTo }),
      },
      idempotencyKey: email.idempotencyKey,
    });

    const id = readString(response.json, "id");
    if (id === undefined || !EMAIL_ID.test(id)) {
      // Resend accepted the request, so the email may have gone out.
      throw new ResendClientError(
        "Resend accepted the email but answered without an email id. Check the Resend logs before sending it again.",
        { status: response.status, outcome: "unknown" },
      );
    }
    return { id };
  },
});

type DomainSummary = { name: string; status?: string };

const readDomains = (json: unknown): DomainSummary[] | null => {
  const data =
    typeof json === "object" && json !== null
      ? (json as Record<string, unknown>).data
      : undefined;
  if (!Array.isArray(data)) return null;

  const domains: DomainSummary[] = [];
  for (const item of data) {
    const name = readString(item, "name");
    if (name === undefined) return null;
    domains.push({ name, status: readString(item, "status") });
  }
  return domains;
};

/**
 * Lists the account's domains to confirm the key and find the sender domain.
 * Sends, creates and bills nothing.
 */
export const verifyResendConnection = async (
  config: ResendConfig,
  deps: ResendHttpClientDeps = {},
): Promise<{ account: string }> => {
  const settings = readSettings(config);
  const senderDomain = settings.from.mailbox
    .slice(settings.from.mailbox.lastIndexOf("@") + 1)
    .toLowerCase();

  let response: IntegrationResponse;
  try {
    // https://resend.com/docs/api-reference/domains/list-domains
    response = await resendRequest(settings, deps, {
      method: "GET",
      path: "/domains",
    });
  } catch (error) {
    // Resend answers restricted_api_key only for a key it recognises, so the
    // key is valid; it may send but read nothing:
    // https://resend.com/docs/api-reference/errors
    if (
      error instanceof ResendClientError &&
      error.status === 401 &&
      error.code === "restricted_api_key"
    ) {
      return {
        account: `Sending-only API key. Resend lets this key send but not read the account, so the sender domain ${senderDomain} was not checked.`,
      };
    }
    throw error;
  }

  const domains = readDomains(response.json);
  if (domains === null) {
    throw new ResendClientError(
      "Resend answered the domain list without a list of domains.",
      { status: response.status },
    );
  }

  const match = domains.find(
    (domain) => domain.name.toLowerCase() === senderDomain,
  );
  if (!match) {
    throw new ResendClientError(
      "The domain of AGENCYOS_EMAIL_FROM is not one of this Resend account's domains. Add and verify it in Resend, or change AGENCYOS_EMAIL_FROM.",
      { status: response.status },
    );
  }
  return {
    account: sanitizeProviderText(
      match.status ? `${match.name} (${match.status})` : match.name,
    ),
  };
};
