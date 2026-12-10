import type { IntegrationErrorDetails } from "@/lib/integrations/errors";
import {
  integrationRequest,
  readString,
  type IntegrationFetch,
  type IntegrationResponse,
} from "@/lib/integrations/http";
import type { IntegrationValues } from "@/lib/integrations/registry";
import { EmbeddingClientError, type EmbeddingClient } from "./embeddings";

export type OpenAiEmbeddingClientDeps = {
  fetch?: IntegrationFetch;
  sleep?: (ms: number) => Promise<void>;
};

type OpenAiConfig = IntegrationValues<"openai">;

export const DEFAULT_EMBEDDING_MODEL = "text-embedding-3-small";

// https://developers.openai.com/api/reference/resources/embeddings/methods/create
const EMBEDDINGS_URL = "https://api.openai.com/v1/embeddings";
// https://developers.openai.com/api/reference/resources/models/methods/retrieve
const MODELS_URL = "https://api.openai.com/v1/models/";

// "8192 tokens for all embedding models". Their tokenizer is byte-level BPE, so
// every token is at least one UTF-8 byte and 8,192 bytes never exceed the
// limit. A longer document is embedded by its beginning.
// https://developers.openai.com/api/docs/guides/embeddings#embedding-models
const MAX_INPUT_BYTES = 8_192;

// A header field value (RFC 9110). fetch throws on a line break, and its error quotes the value.
const HEADER_VALUE = /^[\t\x20-\x7e\x80-\xff]+$/;

// OpenAI's 401 messages quote a masked key; nothing key-shaped is passed on.
const KEY_SHAPED = /\bsk-[\w*.-]*/g;

// Retrying a billing, spend or quota error "won't restore API access".
// https://developers.openai.com/api/docs/guides/error-codes
// https://developers.openai.com/api/docs/guides/rate-limits#retrying-with-exponential-backoff
const QUOTA_TYPE = "insufficient_quota";
const QUOTA_CODES = new Set([
  "insufficient_quota",
  "billing_hard_limit_reached",
  "credit_balance_exhausted",
  "organization_spend_limit_exceeded",
  "project_spend_limit_exceeded",
  "api_key_spend_limit_exceeded",
  "organization_usage_limit_exceeded",
]);

type ProviderFailure = { type?: string; code?: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const embeddingModelOf = (config: OpenAiConfig): string =>
  config.AGENCYOS_EMBEDDING_MODEL ?? DEFAULT_EMBEDDING_MODEL;

const checkedKey = (config: OpenAiConfig): string => {
  const apiKey = config.OPENAI_API_KEY;
  if (!HEADER_VALUE.test(apiKey)) {
    throw new EmbeddingClientError(
      "OPENAI_API_KEY contains a line break or another character that cannot be sent in a request header. Paste the key again.",
    );
  }
  return apiKey;
};

/**
 * The error envelope is `{ error: { message, type, param, code } }`; support
 * asks for the x-request-id header. A 401 message is dropped entirely.
 * https://developers.openai.com/api/docs/guides/error-codes
 * https://developers.openai.com/api/reference/overview#debugging-requests
 */
const explanationOf = (response: IntegrationResponse): string | undefined => {
  const message =
    response.status === 401
      ? undefined
      : readString(response.json, "error", "message")
          ?.replace(KEY_SHAPED, "[redacted]")
          .trim();
  const code = readString(response.json, "error", "code")?.trim();
  const requestId = response.headers.get("x-request-id")?.trim();
  const reference = [code, requestId ? `request ${requestId}` : undefined]
    .filter(Boolean)
    .join(", ");

  if (!message) return reference || undefined;
  return reference ? `${message} (${reference})` : message;
};

const toOpenAiError = (
  message: string,
  details: IntegrationErrorDetails,
  failure: ProviderFailure,
): EmbeddingClientError => {
  const quota =
    details.status === 429 &&
    (failure.type === QUOTA_TYPE ||
      (failure.code !== undefined && QUOTA_CODES.has(failure.code)));

  if (details.status === 401) {
    return new EmbeddingClientError(
      `${message}. Check that OPENAI_API_KEY is a current key from the OpenAI dashboard.`,
      details,
    );
  }
  if (quota) {
    return new EmbeddingClientError(
      `${message}. Add credits or raise the spend limit for this OpenAI key.`,
      { ...details, retryable: false },
    );
  }
  return new EmbeddingClientError(message, details);
};

/**
 * integrationRequest reads the response before it raises the error, so the
 * failure seen by describeFailure is handed to createError for that attempt.
 */
const failureHandling = () => {
  let failure: ProviderFailure = {};
  return {
    describeFailure: (response: IntegrationResponse) => {
      failure = {
        type: readString(response.json, "error", "type"),
        code: readString(response.json, "error", "code"),
      };
      return explanationOf(response);
    },
    createError: (message: string, details: IntegrationErrorDetails) => {
      const current = failure;
      failure = {};
      return toOpenAiError(message, details, current);
    },
  };
};

/** Cuts the text at a character boundary so it is at most MAX_INPUT_BYTES of UTF-8. */
const boundedInput = (text: string): string => {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length <= MAX_INPUT_BYTES) return text;
  let end = MAX_INPUT_BYTES;
  // A UTF-8 continuation byte is 10xxxxxx: the character it belongs to starts earlier.
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end -= 1;
  return new TextDecoder().decode(bytes.subarray(0, end));
};

const readEmbedding = (response: IntegrationResponse): number[] => {
  const data = isRecord(response.json) ? response.json.data : undefined;
  const first: unknown = Array.isArray(data) ? data[0] : undefined;
  const embedding = isRecord(first) ? first.embedding : undefined;

  if (
    !Array.isArray(embedding) ||
    embedding.length === 0 ||
    !embedding.every(
      (value) => typeof value === "number" && Number.isFinite(value),
    )
  ) {
    throw new EmbeddingClientError(
      "OpenAI answered without an embedding AgencyOS can read.",
      { status: response.status, outcome: "unknown" },
    );
  }
  return embedding as number[];
};

export const createOpenAiEmbeddingClient = (
  config: OpenAiConfig,
  deps: OpenAiEmbeddingClientDeps = {},
): EmbeddingClient => {
  const model = embeddingModelOf(config);

  return {
    model,
    embed: async (text) => {
      if (text.trim().length === 0) {
        throw new EmbeddingClientError("text to embed is required");
      }
      const apiKey = checkedKey(config);

      // https://developers.openai.com/api/reference/resources/embeddings/methods/create
      const response = await integrationRequest({
        service: "openai",
        method: "POST",
        url: EMBEDDINGS_URL,
        headers: {
          authorization: `Bearer ${apiKey}`,
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({
          input: boundedInput(text),
          model,
          encoding_format: "float",
        }),
        // An embedding changes nothing at OpenAI, so a repeat costs at most a
        // second embedding. Quota errors are never retried (toOpenAiError).
        retry: "safe",
        secrets: [apiKey],
        ...failureHandling(),
        fetch: deps.fetch,
        sleep: deps.sleep,
      });

      return readEmbedding(response);
    },
  };
};

/**
 * One read-only call: retrieves the embedding model, which proves the key
 * works and can use that model. Nothing is embedded or billed.
 */
export const verifyOpenAiConnection = async (
  config: OpenAiConfig,
  deps: OpenAiEmbeddingClientDeps = {},
): Promise<{ account: string }> => {
  const apiKey = checkedKey(config);
  const model = embeddingModelOf(config);

  // https://developers.openai.com/api/reference/resources/models/methods/retrieve
  const response = await integrationRequest({
    service: "openai",
    method: "GET",
    url: `${MODELS_URL}${encodeURIComponent(model)}`,
    headers: {
      authorization: `Bearer ${apiKey}`,
      accept: "application/json",
    },
    secrets: [apiKey],
    ...failureHandling(),
    fetch: deps.fetch,
    sleep: deps.sleep,
  });

  if (readString(response.json, "id") === undefined) {
    throw new EmbeddingClientError(
      "OpenAI answered without the embedding model AgencyOS asked for.",
      { status: response.status },
    );
  }

  // https://developers.openai.com/api/reference/overview#debugging-requests
  const organization = response.headers.get("openai-organization")?.trim();
  return { account: organization || "OpenAI" };
};
