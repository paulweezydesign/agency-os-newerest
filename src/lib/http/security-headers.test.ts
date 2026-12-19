import { unstable_getResponseFromNextConfig } from "next/experimental/testing/server";
import { describe, expect, it } from "vitest";
import { appNextConfig as nextConfig } from "../../../next.config";
import { SECURITY_HEADERS, securityHeaderRules } from "./security-headers";

const ORIGIN = "https://agencyos.example.com";

describe("security response headers", () => {
  it("are exactly these five", () => {
    expect(SECURITY_HEADERS).toEqual([
      { key: "X-Frame-Options", value: "DENY" },
      { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
    ]);
  });

  it("are the only headers next.config.ts adds", async () => {
    expect(await nextConfig.headers?.()).toEqual(securityHeaderRules());
    expect(securityHeaderRules()).toEqual([{ source: "/:path*", headers: [...SECURITY_HEADERS] }]);
  });

  // Next.js's own matcher for `headers()` decides which paths the rule covers.
  it.each([
    "/",
    "/signin",
    "/dashboard",
    "/dashboard/policy-gates",
    "/portal/projects/project-1",
    "/pay/thank-you",
    "/api/policy-gates/gate-1/decision",
    "/api/auth/callback/github",
    "/api/webhooks/stripe",
    "/_next/static/chunks/main.js",
    "/favicon.ico",
    "/no-such-page",
  ])("are sent with %s", async (path) => {
    const response = await unstable_getResponseFromNextConfig({ url: `${ORIGIN}${path}`, nextConfig });

    for (const { key, value } of SECURITY_HEADERS) {
      expect(response.headers.get(key)).toBe(value);
    }
  });
});
