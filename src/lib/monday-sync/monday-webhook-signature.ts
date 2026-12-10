import { createHmac, timingSafeEqual } from "node:crypto";

// https://developer.monday.com/apps/docs/authorization-header
export const MONDAY_AUTHORIZATION_HEADER = "authorization";

// Allowed difference between Monday.com's clock and ours when reading exp and iat.
export const MONDAY_TOKEN_CLOCK_SKEW_SECONDS = 30;

const SEGMENT = /^[A-Za-z0-9_-]+$/;

export type MondayWebhookTokenVerification =
  | { ok: true }
  | { ok: false; reason: "missing" | "signature" | "expired" | "audience" };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const decodeSegment = (segment: string): unknown => {
  try {
    return JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(segment, "base64url")),
    );
  } catch {
    return undefined;
  }
};

const withoutTrailingSlash = (path: string): string =>
  path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;

/**
 * Whether `aud` names the address the request was sent to. The scheme and the
 * query are not compared: a TLS-terminating proxy can hand the request on
 * over http, and Monday.com lets a webhook URL carry a query parameter.
 */
const isSameEndpoint = (aud: string, endpoint: string): boolean => {
  try {
    const expected = new URL(endpoint);
    const actual = new URL(aud);
    return (
      actual.host === expected.host &&
      withoutTrailingSlash(actual.pathname) === withoutTrailingSlash(expected.pathname)
    );
  } catch {
    return false;
  }
};

/**
 * The address a request was sent to, to compare with `aud`. Next.js builds
 * request.url from the host and port the server listens on (localhost:3000
 * under `next start`), not from the address the sender used, so the host is
 * read from the Host header. A sender can put any host there: unless a proxy
 * routes on it, that binds the token to this path only, and the token must
 * still be signed with the Signing Secret.
 */
export const requestEndpoint = (url: string, host: string | null): string => {
  if (!host) return url;
  try {
    return new URL(new URL(url).pathname, `https://${host}`).href;
  } catch {
    return url;
  }
};

/**
 * Checks the JWT that Monday.com puts in the Authorization header of a board
 * webhook created with a monday app token: an HS256 signature made with the
 * app's Signing Secret, an `exp` that has not passed and an `aud` that names
 * this endpoint.
 * https://developer.monday.com/apps/docs/integration-authorization
 * https://developer.monday.com/apps/docs/authorization-header
 * The token does not cover the request body: it proves that Monday.com sent
 * this request to this endpoint recently, not what the body says.
 */
export const verifyMondayWebhookToken = ({
  authorization,
  secret,
  endpoint,
  now = Date.now(),
}: {
  authorization: string | null;
  secret: string;
  /** The URL this request was sent to. */
  endpoint: string;
  now?: number;
}): MondayWebhookTokenVerification => {
  const token = authorization?.trim().replace(/^Bearer(\s+|$)/i, "") ?? "";
  if (token.length === 0) return { ok: false, reason: "missing" };

  const parts = token.split(".");
  if (parts.length !== 3 || !parts.every((part) => SEGMENT.test(part))) {
    return { ok: false, reason: "signature" };
  }
  const [header, payload, signature] = parts as [string, string, string];
  const decodedHeader = decodeSegment(header);
  // Only HS256: a token that names another algorithm, or none, is refused.
  if (!isRecord(decodedHeader) || decodedHeader.alg !== "HS256") {
    return { ok: false, reason: "signature" };
  }
  const expected = createHmac("sha256", secret).update(`${header}.${payload}`).digest();
  const given = Buffer.from(signature, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return { ok: false, reason: "signature" };
  }

  const claims = decodeSegment(payload);
  if (!isRecord(claims)) return { ok: false, reason: "signature" };

  const nowSeconds = now / 1000;
  const { exp, iat, aud } = claims;
  if (
    typeof exp !== "number" ||
    !Number.isFinite(exp) ||
    nowSeconds > exp + MONDAY_TOKEN_CLOCK_SKEW_SECONDS ||
    (iat !== undefined &&
      (typeof iat !== "number" || iat > nowSeconds + MONDAY_TOKEN_CLOCK_SKEW_SECONDS))
  ) {
    return { ok: false, reason: "expired" };
  }

  const audiences = typeof aud === "string" ? [aud] : Array.isArray(aud) ? aud : [];
  if (
    !audiences.some(
      (audience) => typeof audience === "string" && isSameEndpoint(audience, endpoint),
    )
  ) {
    return { ok: false, reason: "audience" };
  }

  return { ok: true };
};
