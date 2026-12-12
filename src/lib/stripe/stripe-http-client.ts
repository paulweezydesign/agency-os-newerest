import {
  integrationRequest,
  readString,
  sanitizeProviderText,
  type IntegrationFetch,
  type IntegrationResponse,
} from "@/lib/integrations/http";
import type { IntegrationValues } from "@/lib/integrations/registry";
import {
  STRIPE_MAX_AMOUNT_CENTS,
  StripeClientError,
  type StripeCheckoutSession,
  type StripeClient,
  type StripeClientErrorDetails,
  type StripeEndedSessionStatus,
} from "./stripe-client";

export type StripeHttpClientDeps = {
  fetch?: IntegrationFetch;
  sleep?: (ms: number) => Promise<void>;
};

/** The API half of StripeClient; webhook events need only the signing secret. */
export type StripeCheckoutClient = Pick<
  StripeClient,
  "createCheckoutSession" | "expireCheckoutSession"
>;

type StripeConfig = IntegrationValues<"stripe">;

// https://docs.stripe.com/api/authentication ("Make all API requests over HTTPS")
const STRIPE_API_URL = "https://api.stripe.com";

// Without this header Stripe answers in the account's default API version:
// https://docs.stripe.com/api/versioning
const STRIPE_VERSION = "2026-11-18.endive";

// A header field value (RFC 9110). fetch throws on a line break, and its error quotes the value.
const HEADER_VALUE = /^[\t\x20-\x7e\x80-\xff]+$/;

// "Idempotency keys are up to 255 characters long":
// https://docs.stripe.com/api/idempotent_requests
const IDEMPOTENCY_KEY = /^[\x21-\x7e]{1,255}$/;

// "values up to 500 characters long": https://docs.stripe.com/api/metadata
const MAX_METADATA_VALUE = 500;

const SESSION_ID = /^cs_[A-Za-z0-9_]{1,250}$/;

const ACCOUNT_ID = /^acct_[A-Za-z0-9]{1,250}$/;

const ERROR_CODE = /^[a-z0-9_]{1,64}$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// Provider text may already end a sentence, or end in the ellipsis of a cut-off explanation.
const sentence = (text: string): string =>
  /[.!?…]$/.test(text) ? text : `${text}.`;

const unusableVariable = (name: string, expected: string): StripeClientError =>
  new StripeClientError(
    `${name} is set but cannot be used. Set it to ${expected}.`,
  );

type Settings = { secretKey: string; appUrl: string };

const readSecretKey = (value: string): string => {
  // Publishable keys start with pk_ and cannot create anything:
  // https://docs.stripe.com/keys
  if (!HEADER_VALUE.test(value) || value.startsWith("pk_")) {
    throw unusableVariable(
      "STRIPE_SECRET_KEY",
      "a Stripe secret key (sk_...) or restricted key (rk_...), without line breaks",
    );
  }
  return value;
};

const readAppUrl = (value: string): string => {
  const unusable = unusableVariable(
    "AGENCYOS_APP_URL (or AUTH_URL)",
    "an absolute http(s) URL such as https://agencyos.example.com, without a query or fragment",
  );
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw unusable;
  }
  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.username !== "" ||
    url.password !== "" ||
    url.search !== "" ||
    url.hash !== ""
  ) {
    throw unusable;
  }
  return url.href.replace(/\/+$/, "");
};

const readSettings = (config: StripeConfig): Settings => ({
  secretKey: readSecretKey(config.STRIPE_SECRET_KEY),
  appUrl: readAppUrl(config.AGENCYOS_APP_URL),
});

/** Throws the StripeClientError createCheckoutSession would raise for settings that are set but unusable. */
export const checkStripeSettings = (config: StripeConfig): void => {
  readSettings(config);
};

type KeyMode = "test" | "live" | "unknown";

// "Sandbox secret keys start with sk_test_"; live keys start with sk_live_ or rk_live_:
// https://docs.stripe.com/keys and https://docs.stripe.com/keys/restricted-api-keys
const keyMode = (secretKey: string): KeyMode => {
  if (/^(sk|rk)_test_/.test(secretKey)) return "test";
  if (/^(sk|rk)_live_/.test(secretKey)) return "live";
  return "unknown";
};

const describeKey = (secretKey: string): string => {
  const kind = secretKey.startsWith("rk_") ? "restricted key" : "secret key";
  const mode = keyMode(secretKey);
  return mode === "unknown"
    ? `${kind} whose mode cannot be told from its prefix`
    : `${mode}-mode ${kind}`;
};

const hintFor = (details: StripeClientErrorDetails): string | undefined => {
  if (details.status === 401) {
    return "Check that STRIPE_SECRET_KEY is a current Stripe secret key.";
  }
  if (details.status === 403) {
    return "STRIPE_SECRET_KEY lacks a permission this call needs; if it is a restricted key, add the permission Stripe names.";
  }
  return undefined;
};

type StripeFailure = {
  code?: string;
  type?: string;
  shouldRetry?: string | null;
};

/**
 * Stripe's error body is `{ error: { type, code, message, ... } }`:
 * https://docs.stripe.com/api/errors
 */
const toClientError = (
  message: string,
  details: StripeClientErrorDetails,
  failure: StripeFailure,
): StripeClientError => {
  const hint = hintFor(details);
  const text = hint === undefined ? message : `${sentence(message)} ${hint}`;
  let settled: StripeClientErrorDetails = details;

  // Another request with this key is still running, or an earlier one with this
  // key already ran with other parameters: either may have created a session.
  // https://docs.stripe.com/error-low-level#content-errors
  if (failure.code === "idempotency_key_in_use") {
    settled = { ...settled, outcome: "unknown", retryable: true };
  } else if (failure.type === "idempotency_error") {
    settled = { ...settled, outcome: "unknown", retryable: false };
  }

  // https://docs.stripe.com/error-low-level#should-retry
  if (failure.shouldRetry === "false") {
    settled = { ...settled, retryable: false };
  } else if (
    failure.shouldRetry === "true" &&
    settled.retryAfterSeconds === undefined
  ) {
    settled = { ...settled, retryable: true };
  }
  return new StripeClientError(text, settled);
};

type StripeCall = {
  method: "GET" | "POST";
  path: string;
  form?: URLSearchParams;
  idempotencyKey?: string;
};

const stripeRequest = async (
  settings: Settings,
  deps: StripeHttpClientDeps,
  call: StripeCall,
): Promise<IntegrationResponse> => {
  // describeFailure runs just before createError for every HTTP failure, so
  // this holds the failure of the attempt being reported.
  let failure: StripeFailure = {};
  // integrationRequest keeps a write unknown once one attempt may have acted,
  // but cannot see the attempts this adapter reclassifies as unknown.
  let mayHaveActed = false;

  return integrationRequest({
    service: "stripe",
    method: call.method,
    url: `${STRIPE_API_URL}${call.path}`,
    headers: {
      // Bearer auth is the documented alternative to Basic: https://docs.stripe.com/api/authentication
      authorization: `Bearer ${settings.secretKey}`,
      "stripe-version": STRIPE_VERSION,
      ...(call.form === undefined
        ? {}
        : { "content-type": "application/x-www-form-urlencoded" }),
      ...(call.idempotencyKey === undefined
        ? {}
        : { "idempotency-key": call.idempotencyKey }),
    },
    body: call.form?.toString(),
    // A write is retried only with an idempotency key; reads always are.
    retry: call.idempotencyKey === undefined ? undefined : "safe",
    secrets: [settings.secretKey],
    describeFailure: (failed) => {
      const code = readString(failed.json, "error", "code");
      failure = {
        code: code !== undefined && ERROR_CODE.test(code) ? code : undefined,
        type: readString(failed.json, "error", "type"),
        shouldRetry: failed.headers.get("stripe-should-retry"),
      };
      return readString(failed.json, "error", "message");
    },
    createError: (message, details) => {
      const reported = details.status === undefined ? {} : failure;
      const error = toClientError(
        message,
        {
          ...details,
          outcome: mayHaveActed ? "unknown" : details.outcome,
          code: reported.code,
        },
        reported,
      );
      mayHaveActed ||= error.outcome === "unknown";
      return error;
    },
    fetch: deps.fetch,
    sleep: deps.sleep,
  });
};

const toCents = (amount: number): number | null => {
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const cents = Math.round(amount * 100);
  // A whole number of cents converts back to exactly the same number; a
  // fraction of a cent does not. 19.99 * 100 is not exactly 1999, so compare this way.
  if (cents / 100 !== amount) return null;
  return cents >= 1 && cents <= STRIPE_MAX_AMOUNT_CENTS ? cents : null;
};

const checkIdempotencyKey = (idempotencyKey: string | undefined): void => {
  if (idempotencyKey !== undefined && !IDEMPOTENCY_KEY.test(idempotencyKey)) {
    throw new StripeClientError(
      "The idempotency key must be 1 to 255 visible ASCII characters without spaces.",
    );
  }
};

const checkMetadata = (metadata: readonly [string, string][]): void => {
  for (const [name, value] of metadata) {
    if (value.length === 0 || value.length > MAX_METADATA_VALUE) {
      throw new StripeClientError(
        `${name} must be 1 to ${MAX_METADATA_VALUE} characters to be stored on the Checkout Session.`,
      );
    }
  }
};

const parseCheckoutUrl = (value: string | undefined): string | undefined => {
  if (value === undefined) return undefined;
  try {
    return new URL(value).protocol === "https:" ? value : undefined;
  } catch {
    return undefined;
  }
};

type ParsedSession = Pick<
  StripeCheckoutSession,
  "id" | "url" | "amount" | "currency" | "status" | "expiresAt"
>;

/**
 * `expires_at` is epoch seconds: https://docs.stripe.com/api/checkout/sessions/object
 * It only tells the Client how long the link works, so an unreadable value is
 * left out rather than failing a session Stripe has already created.
 */
const parseExpiresAt = (value: unknown): string | undefined => {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    return undefined;
  }
  const expiresAt = new Date(value * 1000);
  return Number.isNaN(expiresAt.getTime()) ? undefined : expiresAt.toISOString();
};

/** The fields the port needs from a Checkout Session object, or null. */
const parseSession = (json: unknown): ParsedSession | null => {
  if (!isRecord(json) || json.object !== "checkout.session") return null;

  const id = readString(json, "id");
  const url = parseCheckoutUrl(readString(json, "url"));
  const amountTotal = json.amount_total;
  const status = json.status;
  if (
    id === undefined ||
    !SESSION_ID.test(id) ||
    url === undefined ||
    typeof amountTotal !== "number" ||
    !Number.isSafeInteger(amountTotal) ||
    amountTotal <= 0 ||
    json.currency !== "usd" ||
    (status !== "open" && status !== "complete")
  ) {
    return null;
  }
  const expiresAt = parseExpiresAt(json.expires_at);
  return {
    id,
    url,
    amount: amountTotal / 100,
    currency: "usd",
    status,
    ...(expiresAt === undefined ? {} : { expiresAt }),
  };
};

// Only an id Stripe issues reaches the URL, as one encoded path segment.
const sessionPath = (sessionId: string): string => {
  if (!SESSION_ID.test(sessionId)) {
    throw new StripeClientError(
      "The Checkout Session id must be one Stripe issued (cs_ followed by letters, digits and underscores).",
    );
  }
  return `/v1/checkout/sessions/${encodeURIComponent(sessionId)}`;
};

/** The `status` of this Checkout Session, or undefined when the answer is another object. */
const readSessionStatus = (json: unknown, sessionId: string): string | undefined =>
  isRecord(json) && json.object === "checkout.session" && json.id === sessionId
    ? readString(json, "status")
    : undefined;

/** Whether the session has ended, from a read that creates and bills nothing; null when Stripe does not say. */
const readEndedStatus = async (
  settings: Settings,
  deps: StripeHttpClientDeps,
  path: string,
  sessionId: string,
): Promise<StripeEndedSessionStatus | null> => {
  let response: IntegrationResponse;
  try {
    // https://docs.stripe.com/api/checkout/sessions/retrieve
    response = await stripeRequest(settings, deps, { method: "GET", path });
  } catch {
    return null;
  }
  const status = readSessionStatus(response.json, sessionId);
  return status === "expired" || status === "complete" ? status : null;
};

/**
 * Public pages a Client is sent to from Checkout. The Client may have no
 * AgencyOS session, so they carry no Project or session id and show none.
 */
export const CHECKOUT_RETURN_PATHS = {
  success: "/pay/thank-you",
  cancel: "/pay/cancelled",
} as const;

export const createStripeHttpClient = (
  config: StripeConfig,
  deps: StripeHttpClientDeps = {},
): StripeCheckoutClient => ({
  createCheckoutSession: async ({
    tenantId,
    projectId,
    amount,
    currency = "usd",
    gateId,
    idempotencyKey,
  }) => {
    const settings = readSettings(config);

    if (currency.trim().toLowerCase() !== "usd") {
      throw new StripeClientError(
        "Deposits are collected in USD only. Request the Deposit in US dollars.",
      );
    }
    const cents = toCents(amount);
    if (cents === null) {
      throw new StripeClientError(
        "The Deposit amount must be a positive number of dollars in whole cents.",
      );
    }
    const metadata: [string, string][] = [
      ["tenantId", tenantId],
      ["projectId", projectId],
    ];
    if (gateId !== undefined) metadata.push(["gateId", gateId]);
    checkMetadata(metadata);
    checkIdempotencyKey(idempotencyKey);

    const form = new URLSearchParams([
      ["mode", "payment"],
      ["line_items[0][price_data][currency]", "usd"],
      ["line_items[0][price_data][product_data][name]", "Deposit"],
      ["line_items[0][price_data][unit_amount]", String(cents)],
      ["line_items[0][quantity]", "1"],
      ["success_url", `${settings.appUrl}${CHECKOUT_RETURN_PATHS.success}`],
      ["cancel_url", `${settings.appUrl}${CHECKOUT_RETURN_PATHS.cancel}`],
      ...metadata.map(([key, value]): [string, string] => [`metadata[${key}]`, value]),
    ]);

    // https://docs.stripe.com/api/checkout/sessions/create
    const response = await stripeRequest(settings, deps, {
      method: "POST",
      path: "/v1/checkout/sessions",
      form,
      idempotencyKey,
    });

    const session = parseSession(response.json);
    if (!session) {
      // Stripe accepted the request, so the session may exist.
      throw new StripeClientError(
        "Stripe accepted the Checkout Session but its answer could not be read. Check the Stripe Dashboard before requesting the Deposit again.",
        { status: response.status, outcome: "unknown" },
      );
    }
    return { ...session, projectId, tenantId };
  },

  expireCheckoutSession: async ({ sessionId, idempotencyKey }) => {
    const settings = readSettings(config);
    const path = sessionPath(sessionId);
    checkIdempotencyKey(idempotencyKey);

    let response: IntegrationResponse;
    try {
      // https://docs.stripe.com/api/checkout/sessions/expire
      response = await stripeRequest(settings, deps, {
        method: "POST",
        path: `${path}/expire`,
        idempotencyKey,
      });
    } catch (error) {
      // Stripe refuses a session that is no longer open with no documented
      // code, so the session's own status says whether it expired or completed.
      if (
        !(error instanceof StripeClientError) ||
        error.outcome !== "not_performed" ||
        error.status === undefined
      ) {
        throw error;
      }
      const ended = await readEndedStatus(settings, deps, path, sessionId);
      if (ended === null) throw error;
      return ended;
    }

    if (readSessionStatus(response.json, sessionId) !== "expired") {
      throw new StripeClientError(
        "Stripe accepted the expiry of the Checkout Session but its answer could not be read. Check the session in the Stripe Dashboard.",
        { status: response.status, outcome: "unknown" },
      );
    }
    return "expired";
  },
});

const readAccountName = (account: Record<string, unknown>): string | undefined =>
  [
    readString(account, "settings", "dashboard", "display_name"),
    readString(account, "business_profile", "name"),
  ]
    .map((name) => name?.trim())
    .find((name) => name !== undefined && name.length > 0);

/**
 * Reads the account the key belongs to and says which mode the key is for.
 * Creates and bills nothing.
 */
export const verifyStripeConnection = async (
  config: StripeConfig,
  deps: StripeHttpClientDeps = {},
): Promise<{ account: string }> => {
  const settings = readSettings(config);
  const key = describeKey(settings.secretKey);

  let response: IntegrationResponse;
  try {
    // https://docs.stripe.com/api/accounts/retrieve (GET /v1/account, operationId GetAccount)
    response = await stripeRequest(settings, deps, {
      method: "GET",
      path: "/v1/account",
    });
  } catch (error) {
    // 403 means Stripe recognised the key but it may not read the account;
    // an unknown key is 401: https://docs.stripe.com/api/errors
    if (
      error instanceof StripeClientError &&
      error.status === 403 &&
      settings.secretKey.startsWith("rk_")
    ) {
      return {
        account: `Stripe accepted this ${key} but it may not read the account, so only the key was checked.`,
      };
    }
    throw error;
  }

  const account = response.json;
  const id = readString(account, "id");
  if (!isRecord(account) || id === undefined || !ACCOUNT_ID.test(id)) {
    throw new StripeClientError("Stripe answered without the account id.", {
      status: response.status,
    });
  }
  const name = readAccountName(account);
  return {
    account: sanitizeProviderText(
      name === undefined ? `${id}, ${key}` : `${name} (${id}), ${key}`,
      [settings.secretKey],
    ),
  };
};
