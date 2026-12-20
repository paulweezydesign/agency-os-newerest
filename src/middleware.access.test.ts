import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { NextRequest } from "next/server";
import { encode } from "next-auth/jwt";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { config, middleware } from "./middleware";

/**
 * The page guard, run as Next.js runs it: a request with a session cookie in,
 * a redirect or a pass-through out. Cookies are encrypted the way Auth.js
 * encrypts them, with a secret that exists only in this file.
 */
const SECRET = "test-only-secret-not-used-in-any-deployment";
const ORIGIN = "https://agencyos.example.com";
const COOKIE = "__Secure-authjs.session-token";
const DAY = 24 * 60 * 60;

// The sign-in time src/auth.ts writes into the token, in seconds.
const nowInSeconds = () => Math.floor(Date.now() / 1000);

const sessionCookie = async (token: Record<string, unknown>, secret = SECRET) =>
  `${COOKIE}=${await encode({ token, secret, salt: COOKIE })}`;

const visit = (path: string, cookie?: string) =>
  middleware(new NextRequest(`${ORIGIN}${path}`, { headers: cookie ? { cookie } : {} }));

const passedThrough = (response: Response) => response.headers.get("x-middleware-next") === "1";

const github = (accountId: number, claims: Record<string, unknown> = {}) => sessionCookie({
  authSource: "github", id: `github:${accountId}`, sub: `github:${accountId}`, signedInAt: nowInSeconds(), ...claims,
});

const demo = (id: string, role: string) =>
  sessionCookie({ authSource: "demo", id, sub: id, role, tenantId: "tenant-default", signedInAt: nowInSeconds() });

beforeEach(() => {
  // A production build with the demo flag left on by mistake.
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("AGENCYOS_ENABLE_DEMO_AUTH", "true");
  vi.stubEnv("AUTH_SECRET", SECRET);
  vi.stubEnv("AGENCYOS_GITHUB_ADMIN_IDS", "42");
  vi.stubEnv("AGENCYOS_GITHUB_OPERATOR_IDS", "43");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the page guard on a production build", () => {
  it.each(["/dashboard", "/dashboard/policy-gates", "/portal", "/portal/projects/project-1"])(
    "sends an anonymous visitor from %s to sign-in and remembers the page",
    async (path) => {
      const response = await visit(path);

      expect(response.status).toBe(307);
      expect(response.headers.get("location")).toBe(
        `${ORIGIN}/signin?callbackUrl=${encodeURIComponent(path)}`,
      );
    },
  );

  // A production Next.js server also serves a page at a percent-encoded path that
  // decodes to it, such as /%64ashboard for /dashboard (middleware.api-origin.test.ts).
  it.each(["/%64ashboard", "/dashboard%2Fpolicy-gates", "/%70ortal", "/%70ortal/projects/project-1"])(
    "sends an anonymous visitor from %s, which decodes to a guarded page, to sign-in",
    async (path) => {
      const response = await visit(path);

      expect(response.status).toBe(307);
      expect(response.headers.get("location")).toBe(
        `${ORIGIN}/signin?callbackUrl=${encodeURIComponent(path)}`,
      );
    },
  );

  it("lets an allowlisted account into a dashboard page at its encoded path", async () => {
    expect(passedThrough(await visit("/%64ashboard/clients", await github(42)))).toBe(true);
  });

  it.each([42, 43])("lets allowlisted GitHub account %i into the dashboard", async (accountId) => {
    expect(passedThrough(await visit("/dashboard/clients", await github(accountId)))).toBe(true);
  });

  it("keeps an operator out of the Client portal", async () => {
    const response = await visit("/portal", await github(42));

    expect(response.headers.get("location")).toBe(`${ORIGIN}/dashboard`);
  });

  it("stops letting an account in as soon as it leaves the allowlist", async () => {
    const cookie = await github(42);
    expect(passedThrough(await visit("/dashboard", cookie))).toBe(true);

    vi.stubEnv("AGENCYOS_GITHUB_ADMIN_IDS", "");

    const response = await visit("/dashboard", cookie);
    expect(response.headers.get("location")).toBe(`${ORIGIN}/signin?callbackUrl=%2Fdashboard`);
  });

  it("ignores a role and tenant written into the token", async () => {
    const outsider = await github(99, { role: "admin", tenantId: "tenant-default" });

    expect(passedThrough(await visit("/dashboard", outsider))).toBe(false);
  });

  it("lets a session in until 7 days after sign-in, and sends it to sign-in from then on", async () => {
    const lastMinute = await github(42, { signedInAt: nowInSeconds() - 7 * DAY + 60 });
    const ended = await github(42, { signedInAt: nowInSeconds() - 7 * DAY });

    expect(passedThrough(await visit("/dashboard", lastMinute))).toBe(true);
    expect((await visit("/dashboard", ended)).headers.get("location")).toBe(`${ORIGIN}/signin?callbackUrl=%2Fdashboard`);
  });

  it("sends a session without a sign-in time to sign-in, as every session issued before the limit has none", async () => {
    const response = await visit("/dashboard", await github(42, { signedInAt: undefined }));

    expect(response.headers.get("location")).toBe(`${ORIGIN}/signin?callbackUrl=%2Fdashboard`);
  });

  it.each([
    ["user-admin", "admin", "/dashboard"],
    ["user-operator", "agent-operator", "/dashboard"],
    ["user-client", "client", "/portal"],
  ])("does not let the demo session of %s in", async (id, role, path) => {
    const response = await visit(path, await demo(id, role));

    expect(response.headers.get("location")).toBe(
      `${ORIGIN}/signin?callbackUrl=${encodeURIComponent(path)}`,
    );
  });

  it("does not accept a session encrypted with another secret", async () => {
    const cookie = await sessionCookie({ authSource: "github", id: "github:42", signedInAt: nowInSeconds() }, "another-test-secret");

    expect(passedThrough(await visit("/dashboard", cookie))).toBe(false);
  });
});

describe("the page guard in local development with demo sign-in on", () => {
  beforeEach(() => {
    vi.stubEnv("NODE_ENV", "development");
  });

  it("lets the demo Client into the portal and out of the dashboard", async () => {
    const cookie = await demo("user-client", "client");

    expect(passedThrough(await visit("/portal", cookie))).toBe(true);
    expect((await visit("/dashboard", cookie)).headers.get("location")).toBe(`${ORIGIN}/portal`);
  });

  it("lets a demo operator into the dashboard", async () => {
    expect(passedThrough(await visit("/dashboard", await demo("user-operator", "agent-operator")))).toBe(true);
  });

  // Next.js writes a loopback address as localhost in nextUrl, so a local run opened at
  // 127.0.0.1 is redirected to another origin. The browser checks open the app at localhost.
  it("redirects a visit to 127.0.0.1 to localhost", async () => {
    const response = await middleware(new NextRequest("http://127.0.0.1:3000/dashboard"));

    expect(response.headers.get("location")).toBe("http://localhost:3000/signin?callbackUrl=%2Fdashboard");
  });
});

describe("what the page guard covers", () => {
  it.each(["/dashboard", "/dashboard/operator-pilot/lead-1", "/portal", "/portal/projects/project-1"])(
    "runs for %s",
    (url) => {
      expect(unstable_doesMiddlewareMatch({ config, url })).toBe(true);
    },
  );

  // The middleware runs for every page to set its Content-Security-Policy (middleware.csp.test.ts).
  it.each(["/signin", "/", "/pay/thank-you", "/no-such-page"])("lets a signed-out visitor see %s", async (path) => {
    expect(passedThrough(await visit(path))).toBe(true);
  });

  // These check access themselves; see the route tests. The middleware runs for them
  // only to refuse a write from another origin (middleware.api-origin.test.ts).
  it.each(["/api/clients", "/api/auth/session", "/api/webhooks/stripe"])(
    "does not send a signed-out request to %s to sign-in",
    async (path) => {
      expect(passedThrough(await visit(path))).toBe(true);
    },
  );
});
