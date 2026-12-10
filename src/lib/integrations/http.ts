import { withRetry } from "@/lib/http/with-retry";
import { IntegrationError, type IntegrationErrorDetails } from "./errors";
import { INTEGRATIONS, type IntegrationId } from "./registry";

/**
 * The one way AgencyOS makes an HTTP call to an outside service.
 *
 * It adds a deadline, retries only what is safe to retry (ADR-0007), and turns
 * every failure into an IntegrationError that says whether the service may
 * have acted. Adapters build the URL from constants and encoded path
 * segments; never pass a host that came from user input.
 */

export type IntegrationFetch = (
  input: string,
  init: RequestInit,
) => Promise<Response>;

export type IntegrationResponse = {
  status: number;
  headers: Headers;
  text: string;
  /** The parsed body when it is JSON, otherwise undefined. */
  json: unknown;
};

export type IntegrationRequestOptions = {
  service: IntegrationId;
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  url: string;
  headers?: Record<string, string>;
  body?: string;
  /**
   * "safe" allows automatic retries. Use it for reads, and for a write only
   * when the request carries an idempotency key the provider honours.
   * Defaults to "safe" for GET and "never" for everything else.
   */
  retry?: "safe" | "never";
  timeoutMs?: number;
  /** Credentials used by this request. They are scrubbed from error text. */
  secrets?: readonly string[];
  /** Pulls the provider's own explanation out of a failed response. */
  describeFailure?: (response: IntegrationResponse) => string | undefined;
  /** Lets an adapter raise its own error class. */
  createError?: (
    message: string,
    details: IntegrationErrorDetails,
  ) => IntegrationError;
  fetch?: IntegrationFetch;
  sleep?: (ms: number) => Promise<void>;
};

const DEFAULT_TIMEOUT_MS = 10_000;
const RETRIES = 2;
const BASE_DELAY_MS = 200;
const MAX_RETRY_AFTER_SECONDS = 5;
const MAX_ERROR_TEXT = 300;

const parseJson = (text: string): unknown => {
  if (text.length === 0) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const parseRetryAfter = (headers: Headers): number | undefined => {
  const raw = headers.get("retry-after");
  if (!raw) return undefined;
  const seconds = Number(raw);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : undefined;
};

/** Removes credentials and control characters, and bounds the length. */
export const sanitizeProviderText = (
  text: string,
  secrets: readonly string[] = [],
): string => {
  let clean = text;
  for (const secret of secrets) {
    if (secret.length >= 4) clean = clean.split(secret).join("[redacted]");
  }
  clean = clean.replace(/\s+/g, " ").trim();
  return clean.length > MAX_ERROR_TEXT
    ? `${clean.slice(0, MAX_ERROR_TEXT)}…`
    : clean;
};

export const integrationRequest = async (
  options: IntegrationRequestOptions,
): Promise<IntegrationResponse> => {
  const label = INTEGRATIONS[options.service].label;
  const isRead = options.method === "GET";
  const retry = options.retry ?? (isRead ? "safe" : "never");
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const doFetch: IntegrationFetch = options.fetch ?? fetch;
  const secrets = options.secrets ?? [];

  // Once one attempt may have been carried out, a later refusal does not undo
  // it: every error after that reports the outcome as unknown.
  let mayHaveActed = false;

  const fail = (message: string, details: IntegrationErrorDetails) => {
    const clean = sanitizeProviderText(message, secrets);
    if (details.outcome === "unknown") mayHaveActed = true;
    const settled: IntegrationErrorDetails = mayHaveActed
      ? { ...details, outcome: "unknown" }
      : details;
    return options.createError
      ? options.createError(clean, settled)
      : new IntegrationError(options.service, clean, settled);
  };

  const attempt = async (): Promise<IntegrationResponse> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      let response: Response;
      let text: string;
      try {
        response = await doFetch(options.url, {
          method: options.method,
          headers: options.headers,
          body: options.body,
          signal: controller.signal,
          // A redirect must never carry credentials to another origin.
          redirect: "manual",
        });
        text = await response.text();
      } catch (error) {
        // A write that never came back may still have been carried out.
        throw fail(
          controller.signal.aborted
            ? `${label} did not answer within ${timeoutMs}ms`
            : `${label} could not be reached`,
          {
            outcome: isRead ? "not_performed" : "unknown",
            retryable: true,
            cause: error,
          },
        );
      }

      const result: IntegrationResponse = {
        status: response.status,
        headers: response.headers,
        text,
        json: parseJson(text),
      };

      if (response.status >= 200 && response.status < 300) {
        return result;
      }

      const status = response.status;
      const retryAfterSeconds = parseRetryAfter(response.headers);
      const detail = options.describeFailure?.(result);
      throw fail(
        `${label} request failed (${status})${detail ? `: ${detail}` : ""}`,
        {
          status,
          // 4xx and 429 mean the service refused. A 5xx on a write is ambiguous.
          outcome: status >= 500 && !isRead ? "unknown" : "not_performed",
          retryable:
            (status === 408 || status === 429 || status >= 500) &&
            (retryAfterSeconds === undefined ||
              retryAfterSeconds <= MAX_RETRY_AFTER_SECONDS),
          retryAfterSeconds,
        },
      );
    } finally {
      clearTimeout(timer);
    }
  };

  if (retry === "never") {
    return attempt();
  }

  return withRetry(attempt, {
    retries: RETRIES,
    baseDelayMs: BASE_DELAY_MS,
    // attempt() enforces its own deadline; this outer one is only a backstop.
    timeoutMs: timeoutMs + 1_000,
    sleep: options.sleep,
    shouldRetry: (error) => error instanceof IntegrationError && error.retryable,
    delayMs: (error) =>
      error instanceof IntegrationError && error.retryAfterSeconds !== undefined
        ? error.retryAfterSeconds * 1_000
        : undefined,
  });
};

/** `Authorization: Bearer …` plus JSON content headers. */
export const bearerJsonHeaders = (token: string): Record<string, string> => ({
  authorization: `Bearer ${token}`,
  "content-type": "application/json",
  accept: "application/json",
});

/** Reads a string field from an unknown JSON value without trusting its shape. */
export const readString = (value: unknown, ...path: string[]): string | undefined => {
  let current: unknown = value;
  for (const key of path) {
    if (typeof current !== "object" || current === null) return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return typeof current === "string" ? current : undefined;
};
