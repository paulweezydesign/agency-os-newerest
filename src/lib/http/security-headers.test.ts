import { unstable_getResponseFromNextConfig } from "next/experimental/testing/server";
import { describe, expect, it } from "vitest";
import { appNextConfig as nextConfig } from "../../../next.config";
import { SECURITY_HEADERS, pageContentSecurityPolicy, securityHeaderRules } from "./security-headers";

const ORIGIN = "https://agencyos.example.com";
const NONCE = "ZDZhNjE4YzUtM2Q0Yi00ZWQ3LWJmNmEtMjU1ZjE2NDE3YzBm";

const PAGES = ["/", "/signin", "/dashboard", "/dashboard/policy-gates", "/portal/projects/project-1", "/pay/thank-you", "/no-such-page"];
const NOT_PAGES = [
  "/api/policy-gates/gate-1/decision",
  "/api/auth/callback/github",
  "/api/webhooks/stripe",
  "/_next/static/chunks/main.js",
  "/_next/image",
  "/favicon.ico",
];

// Next.js's own matcher for `headers()` decides which paths each rule covers.
const configHeaders = async (path: string) =>
  (await unstable_getResponseFromNextConfig({ url: `${ORIGIN}${path}`, nextConfig })).headers;

describe("security response headers", () => {
  it("are exactly these four, besides the Content-Security-Policy", () => {
    expect(SECURITY_HEADERS).toEqual([
      { key: "X-Frame-Options", value: "DENY" },
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
    ]);
  });

  it("are the only headers next.config.ts adds", async () => {
    expect(await nextConfig.headers?.()).toEqual(securityHeaderRules());
  });

  it.each([...PAGES, ...NOT_PAGES])("are sent with %s", async (path) => {
    const headers = await configHeaders(path);

    for (const { key, value } of SECURITY_HEADERS) {
      expect(headers.get(key)).toBe(value);
    }
  });
});

describe("the Content-Security-Policy in next.config.ts", () => {
  it.each(NOT_PAGES)("forbids framing %s, which is not a page", async (path) => {
    expect((await configHeaders(path)).get("Content-Security-Policy")).toBe("frame-ancestors 'none'");
  });

  // src/middleware.ts gives each page its own policy (src/middleware.csp.test.ts).
  it.each(PAGES)("is not sent with the page %s", async (path) => {
    expect((await configHeaders(path)).has("Content-Security-Policy")).toBe(false);
  });
});

describe("the Content-Security-Policy of a page", () => {
  it("on a production build allows scripts and styles only with the nonce, and everything else only from AgencyOS itself", () => {
    expect(pageContentSecurityPolicy(NONCE, false)).toBe([
      "default-src 'self'",
      `script-src 'self' 'nonce-${NONCE}' 'strict-dynamic'`,
      `style-src 'self' 'nonce-${NONCE}'`,
      "img-src 'self' blob: data:",
      "font-src 'self'",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ].join("; "));
  });

  it("in local development also allows eval and inline styles, which next dev needs", () => {
    expect(pageContentSecurityPolicy(NONCE, true)).toBe([
      "default-src 'self'",
      `script-src 'self' 'nonce-${NONCE}' 'strict-dynamic' 'unsafe-eval'`,
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' blob: data:",
      "font-src 'self'",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ].join("; "));
  });
});
