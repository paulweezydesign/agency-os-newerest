import type { IntegrationErrorDetails } from "@/lib/integrations/errors";
import {
  integrationRequest,
  readString,
  sanitizeProviderText,
  type IntegrationFetch,
  type IntegrationResponse,
} from "@/lib/integrations/http";
import type { IntegrationValues } from "@/lib/integrations/registry";
import { FigmaClientError, type FigmaClient } from "./figma-client";

export type FigmaHttpClientDeps = {
  fetch?: IntegrationFetch;
  sleep?: (ms: number) => Promise<void>;
};

type FigmaConfig = IntegrationValues<"figma">;

type Refusals = {
  /** Replaces the message of a 404. */
  notFound?: string;
  /** Added when Figma turns the token away (401 or 403). */
  tokenRefused: string;
};

// https://developers.figma.com/docs/rest-api/#base-url
const FIGMA_API_URL = "https://api.figma.com";

// Figma does not document a key's alphabet; this is what parseFigmaFileKey yields.
const FILE_KEY = /^[A-Za-z0-9]{1,128}$/;

// A header field value (RFC 9110). fetch throws on a line break, and its error quotes the value.
const HEADER_VALUE = /^[\t\x20-\x7e\x80-\xff]+$/;

/** Figma's error bodies are `{ status, err }` or `{ error: true, status, message }`. */
const explanationOf = (json: unknown): string | undefined =>
  readString(json, "err") || readString(json, "message") || undefined;

// A successful body carries `err: null` or `error: false` when it carries either.
const reportsError = (json: unknown): boolean =>
  Boolean(readString(json, "err")) ||
  (typeof json === "object" &&
    json !== null &&
    "error" in json &&
    json.error === true);

// Provider text may already end a sentence, or end in the ellipsis of a cut-off explanation.
const sentence = (text: string): string =>
  /[.!?…]$/.test(text) ? text : `${text}.`;

const refusalMessage = (
  message: string,
  { status, retryAfterSeconds }: IntegrationErrorDetails,
  refusals: Refusals,
): string => {
  if (status === 404 && refusals.notFound) {
    return refusals.notFound;
  }
  if (status === 401 || status === 403) {
    return `${sentence(message)} ${refusals.tokenRefused}`;
  }
  if (status === 429 && retryAfterSeconds !== undefined) {
    return `${sentence(message)} Figma asks to wait ${retryAfterSeconds} seconds before trying again.`;
  }
  return message;
};

/** Both Figma calls are reads, so integrationRequest retries them. */
const figmaGet = async (
  config: FigmaConfig,
  deps: FigmaHttpClientDeps,
  path: string,
  refusals: Refusals,
): Promise<IntegrationResponse> => {
  const token = config.FIGMA_ACCESS_TOKEN;
  if (!HEADER_VALUE.test(token)) {
    throw new FigmaClientError(
      "FIGMA_ACCESS_TOKEN contains a line break or another character that cannot be sent in a request header. Paste the token again.",
    );
  }

  const response = await integrationRequest({
    service: "figma",
    method: "GET",
    url: `${FIGMA_API_URL}${path}`,
    // Personal and plan access tokens both travel in X-Figma-Token:
    // https://developers.figma.com/docs/rest-api/personal-access-tokens/#use-the-personal-access-token
    headers: { "x-figma-token": token, accept: "application/json" },
    secrets: [token],
    describeFailure: (failed) => explanationOf(failed.json),
    createError: (message, details) =>
      new FigmaClientError(refusalMessage(message, details, refusals), details),
    fetch: deps.fetch,
    sleep: deps.sleep,
  });

  if (reportsError(response.json)) {
    throw new FigmaClientError(
      sanitizeProviderText(
        `Figma reported an error: ${explanationOf(response.json) ?? "no explanation given"}`,
        [token],
      ),
      { status: response.status },
    );
  }
  return response;
};

export const createFigmaHttpClient = (
  config: FigmaConfig,
  deps: FigmaHttpClientDeps = {},
): FigmaClient => ({
  getFile: async ({ fileKey }) => {
    if (!FILE_KEY.test(fileKey)) {
      throw new FigmaClientError(
        "That is not a Figma file key. Use the key from a figma.com file or design link.",
      );
    }

    // File metadata is the lightest call that returns the name; GET file sends the whole document:
    // https://developers.figma.com/docs/rest-api/file-endpoints/#get-file-metadata-endpoint
    const response = await figmaGet(
      config,
      deps,
      `/v1/files/${encodeURIComponent(fileKey)}/meta`,
      {
        notFound: `Figma file "${fileKey}" was not found. Check the link and token access.`,
        tokenRefused: `The access token cannot open file "${fileKey}". Check that FIGMA_ACCESS_TOKEN has not expired, has the file_metadata:read scope and belongs to an account that can view the file.`,
      },
    );

    const name = readString(response.json, "file", "name");
    if (!name?.trim()) {
      throw new FigmaClientError(
        `Figma answered without a name for file "${fileKey}".`,
        { status: response.status },
      );
    }
    return { key: fileKey, name };
  },
});

/** Reads the account the token belongs to. Creates, sends and bills nothing. */
export const verifyFigmaConnection = async (
  config: FigmaConfig,
  deps: FigmaHttpClientDeps = {},
): Promise<{ account: string }> => {
  // https://developers.figma.com/docs/rest-api/users-endpoints/#get-me-endpoint
  const response = await figmaGet(config, deps, "/v1/me", {
    tokenRefused:
      "Check that FIGMA_ACCESS_TOKEN is a personal access token that has not expired and has the current_user:read scope. A plan access token cannot read its account.",
  });

  const account =
    readString(response.json, "email")?.trim() ||
    readString(response.json, "handle")?.trim();
  if (!account) {
    throw new FigmaClientError(
      "Figma answered without an account email or name.",
      { status: response.status },
    );
  }
  return { account };
};
