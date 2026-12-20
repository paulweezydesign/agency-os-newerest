import { unstable_doesMiddlewareMatch, unstable_getResponseFromNextConfig } from "next/experimental/testing/server";
import { NextRequest } from "next/server";
import { encode } from "next-auth/jwt";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appNextConfig as nextConfig } from "../next.config";
import { config, middleware } from "./middleware";

/**
 * The Content-Security-Policy of every page, run as Next.js runs the middleware. The
 * middleware makes a nonce for each request, puts it in the policy on the response and
 * on the request, and hands it to the root layout in x-nonce. Next.js reads it from the
 * request's policy and writes it on the scripts it renders into the page.
 */
const SECRET = "test-only-secret-not-used-in-any-deployment";
const ORIGIN = "https://agencyos.example.com";
const COOKIE = "__Secure-authjs.session-token";

const signedIn = async (token: Record<string, unknown>) => ({
  cookie: `${COOKIE}=${await encode({ token: { ...token, signedInAt: Math.floor(Date.now() / 1000) }, secret: SECRET, salt: COOKIE })}`,
});
const operator = () => signedIn({ authSource: "github", id: "github:42", sub: "github:42" });
const demoClient = () =>
  signedIn({ authSource: "demo", id: "user-client", sub: "user-client", role: "client", tenantId: "tenant-default" });
const visitor = async () => ({});

const visit = (path: string, headers: Record<string, string> = {}) =>
  middleware(new NextRequest(`${ORIGIN}${path}`, { headers }));

// NextResponse.next({ request }) hands the request headers it changed to the page this way.
const forwarded = (response: Response, name: string) => response.headers.get(`x-middleware-request-${name}`);
const policyOf = (response: Response) => response.headers.get("content-security-policy") ?? "";
const nonceOf = (policy: string) => policy.match(/'nonce-([^']+)'/)?.[1];
const directive = (policy: string, name: string) =>
  policy.split("; ").find((part) => part.split(" ")[0] === name);

const PAGES: [string, typeof visitor][] = [
  ["/", visitor],
  ["/signin", visitor],
  ["/dashboard", operator],
  ["/pay/thank-you", visitor],
  ["/no-such-page", visitor],
];

beforeEach(() => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("AUTH_SECRET", SECRET);
  vi.stubEnv("AGENCYOS_GITHUB_ADMIN_IDS", "42");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the Content-Security-Policy of a page", () => {
  it.each(PAGES)("on %s allows only the scripts with this request's nonce, and no framing", async (path, who) => {
    const response = await visit(path, await who());
    const policy = policyOf(response);
    const nonce = nonceOf(policy);

    expect(response.headers.get("x-middleware-next")).toBe("1");
    // A CSP nonce is base64 or base64url; this one is at least 16 random bytes.
    expect(nonce).toMatch(/^[A-Za-z0-9+/_-]{22,}={0,2}$/);
    expect(directive(policy, "script-src")).toBe(`script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`);
    expect(directive(policy, "frame-ancestors")).toBe("frame-ancestors 'none'");
    expect(forwarded(response, "x-nonce")).toBe(nonce);
    expect(forwarded(response, "content-security-policy")).toBe(policy);
  });

  it.each(PAGES)("on %s has a new nonce on every request", async (path, who) => {
    const first = nonceOf(policyOf(await visit(path, await who())));
    const second = nonceOf(policyOf(await visit(path, await who())));

    expect(first).toBeDefined();
    expect(second).not.toBe(first);
  });

  it("allows no inline style and no eval on a production build", async () => {
    const policy = policyOf(await visit("/signin"));

    expect(directive(policy, "style-src")).toBe(`style-src 'self' 'nonce-${nonceOf(policy)}'`);
    expect(policy).not.toMatch(/unsafe/);
  });

  it("allows eval and inline styles in local development, which next dev needs", async () => {
    vi.stubEnv("NODE_ENV", "development");
    const policy = policyOf(await visit("/signin"));

    expect(directive(policy, "script-src")).toBe(`script-src 'self' 'nonce-${nonceOf(policy)}' 'strict-dynamic' 'unsafe-eval'`);
    expect(directive(policy, "style-src")).toBe("style-src 'self' 'unsafe-inline'");
  });

  // Only a Client signed in with local demo sign-in reaches the portal today.
  it("covers a portal page in local development", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("AGENCYOS_ENABLE_DEMO_AUTH", "true");
    const response = await visit("/portal", await demoClient());
    const policy = policyOf(response);
    const nonce = nonceOf(policy);

    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(directive(policy, "script-src")).toBe(`script-src 'self' 'nonce-${nonce}' 'strict-dynamic' 'unsafe-eval'`);
    expect(forwarded(response, "x-nonce")).toBe(nonce);
  });

  it("replaces a nonce the request names itself", async () => {
    const response = await visit("/signin", { "x-nonce": "chosen", "content-security-policy": "script-src 'nonce-chosen'" });

    expect(forwarded(response, "x-nonce")).toBe(nonceOf(policyOf(response)));
    expect(forwarded(response, "content-security-policy")).not.toContain("chosen");
  });

  it("is left to next.config.ts on an API route", async () => {
    const response = await visit("/api/clients");

    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(response.headers.has("content-security-policy")).toBe(false);
    expect(forwarded(response, "x-nonce")).toBeNull();
  });
});

describe("what the middleware covers", () => {
  it.each(["/", "/signin", "/pay/thank-you", "/pay/cancelled", "/no-such-page", "/dashboard", "/portal/projects/project-1", "/api/clients"])(
    "runs for %s",
    (url) => {
      expect(unstable_doesMiddlewareMatch({ config, url })).toBe(true);
    },
  );

  it.each(["/_next/static/chunks/main.js", "/_next/image", "/favicon.ico"])("does not run for %s, which Next.js serves itself", (url) => {
    expect(unstable_doesMiddlewareMatch({ config, url })).toBe(false);
  });
});

// Two policies would both apply, and which one a host keeps when both set the header is
// not something to rely on.
describe("exactly one Content-Security-Policy", () => {
  it.each<[string, typeof visitor]>([
    ...PAGES,
    ["/api", visitor],
    ["/api/clients", visitor],
    ["/api/auth/callback/github", visitor],
    ["/api/webhooks/stripe", visitor],
    ["/_next/static/chunks/main.js", visitor],
    ["/_next/image", visitor],
    ["/favicon.ico", visitor],
  ])("arrives with %s", async (path, who) => {
    const fromConfig = (await unstable_getResponseFromNextConfig({ url: `${ORIGIN}${path}`, nextConfig }))
      .headers.get("content-security-policy");
    const fromMiddleware = unstable_doesMiddlewareMatch({ config, url: path })
      ? (await visit(path, await who())).headers.get("content-security-policy")
      : null;

    expect([fromConfig, fromMiddleware].filter((policy) => policy !== null)).toHaveLength(1);
  });
});
