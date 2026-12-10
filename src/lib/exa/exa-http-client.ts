import type { IntegrationErrorDetails } from "@/lib/integrations/errors";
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
  ExaClientError,
  type ExaClient,
  type ExaSearchResult,
} from "./exa-client";

export type ExaHttpClientDeps = {
  fetch?: IntegrationFetch;
  sleep?: (ms: number) => Promise<void>;
};

type ExaConfig = IntegrationValues<"exa">;

// https://exa.ai/docs/reference/search
const EXA_SEARCH_URL = "https://api.exa.ai/search";

const DEFAULT_RESULTS = 5;
// "The maximum public limit is 100 results." Results above 10 are billed on top of the request.
const MAX_RESULTS = 100;

// Exa's per-result budget for highlight text; 500 characters is the smallest budget it publishes results for:
// https://exa.ai/docs/search/highlights
const HIGHLIGHT_CHARACTERS = 500;
// The joined snippet is bounded again here, with room for the separators Exa puts between passages.
const MAX_SNIPPET_CHARACTERS = 600;
const MAX_TITLE_CHARACTERS = 200;

// A header field value (RFC 9110). fetch throws on a line break, and its error quotes the value.
const HEADER_VALUE = /^[\t\x20-\x7e\x80-\xff]+$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Exa's error envelope is `{ requestId, error, tag }`, and support asks for the request id:
 * https://exa.ai/docs/admin/error-codes#error-response-structure
 */
const explanationOf = (response: IntegrationResponse): string | undefined => {
  const error = readString(response.json, "error")?.trim();
  const tag = readString(response.json, "tag")?.trim();
  const requestId =
    readString(response.json, "requestId")?.trim() ||
    response.headers.get("x-request-id")?.trim();
  const reference = [tag, requestId ? `request ${requestId}` : undefined]
    .filter(Boolean)
    .join(", ");

  if (!error) return reference || undefined;
  return reference ? `${error} (${reference})` : error;
};

/**
 * Exa bills every search and accepts no idempotency key, so a search is sent
 * again only where Exa says the first one never ran: a 429 refusal, and a 503
 * ("The request was not processed and is not billed"). A 500, a 504 or a lost
 * answer may have been billed, so those are sent once.
 * https://exa.ai/docs/admin/error-codes#http-status-codes
 */
const toExaError = (
  message: string,
  details: IntegrationErrorDetails,
): ExaClientError => {
  const { status } = details;
  return new ExaClientError(
    status === 401
      ? `${message}. Check that EXA_API_KEY is a current key from the Exa dashboard.`
      : message,
    {
      ...details,
      outcome: status === 503 ? "not_performed" : details.outcome,
      retryable:
        (status === 429 || status === 503) && details.retryable === true,
    },
  );
};

const bounded = (text: string, max: number): string => {
  const characters = Array.from(text.replace(/[\s\p{Cc}]+/gu, " ").trim());
  return characters.length > max
    ? `${characters.slice(0, max - 1).join("").trimEnd()}…`
    : characters.join("");
};

const isWebUrl = (value: string): boolean => {
  try {
    const { protocol } = new URL(value);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
};

/**
 * `url` is always present. `title` is a string in the API reference and
 * `string | null` in Exa's own SDK types. `highlights` is optional even when
 * requested, so a result without any has an empty snippet.
 */
const parseResult = (value: unknown): ExaSearchResult | undefined => {
  if (!isRecord(value)) return undefined;
  const { title, url, highlights } = value;

  if (typeof url !== "string" || !isWebUrl(url)) return undefined;
  if (typeof title !== "string" && title !== null) return undefined;

  const passages = highlights ?? [];
  if (
    !Array.isArray(passages) ||
    !passages.every((passage) => typeof passage === "string")
  ) {
    return undefined;
  }

  return {
    title: bounded(title ?? "", MAX_TITLE_CHARACTERS),
    url,
    snippet: bounded(passages.join(" "), MAX_SNIPPET_CHARACTERS),
  };
};

export const createExaHttpClient = (
  config: ExaConfig,
  deps: ExaHttpClientDeps = {},
): ExaClient => ({
  search: async ({ query, numResults = DEFAULT_RESULTS }) => {
    const apiKey = config.EXA_API_KEY;
    const trimmedQuery = query.trim();

    if (trimmedQuery.length === 0) {
      throw new ExaClientError("query is required");
    }
    if (
      !Number.isInteger(numResults) ||
      numResults < 1 ||
      numResults > MAX_RESULTS
    ) {
      throw new ExaClientError(
        `numResults must be a whole number from 1 to ${MAX_RESULTS}`,
      );
    }
    if (!HEADER_VALUE.test(apiKey)) {
      throw new ExaClientError(
        "EXA_API_KEY contains a line break or another character that cannot be sent in a request header. Paste the key again.",
      );
    }

    // https://exa.ai/docs/reference/search
    const response = await integrationRequest({
      service: "exa",
      method: "POST",
      url: EXA_SEARCH_URL,
      headers: bearerJsonHeaders(apiKey),
      body: JSON.stringify({
        query: trimmedQuery,
        // The documented default, sent so the price of a search cannot move with it.
        type: "auto",
        numResults,
        // Highlights are the query-relevant excerpts; `text` is the whole page and `summary` costs extra.
        contents: { highlights: { maxCharacters: HIGHLIGHT_CHARACTERS } },
      }),
      // "safe" only hands the decision to toExaError, which allows 429 and 503 and nothing else.
      retry: "safe",
      secrets: [apiKey],
      describeFailure: explanationOf,
      createError: toExaError,
      fetch: deps.fetch,
      sleep: deps.sleep,
    });

    const results = isRecord(response.json) ? response.json.results : undefined;

    if (!Array.isArray(results)) {
      // Exa documents no error inside a 200 for a search; this covers one arriving anyway.
      if (readString(response.json, "error")?.trim()) {
        throw new ExaClientError(
          sanitizeProviderText(
            `Exa reported an error: ${explanationOf(response)}`,
            [apiKey],
          ),
          { status: response.status },
        );
      }
      throw new ExaClientError("Exa answered without a list of results.", {
        status: response.status,
        outcome: "unknown",
      });
    }

    return results.slice(0, numResults).map((value, index) => {
      const result = parseResult(value);
      if (!result) {
        throw new ExaClientError(
          `Exa answered with a result AgencyOS cannot read (result ${index + 1}).`,
          { status: response.status, outcome: "unknown" },
        );
      }
      return result;
    });
  },
});
