import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { config, middleware } from "./middleware";

/**
 * The cross-site check on the API, run as Next.js runs the middleware. A page on
 * another origin can make the operator's browser send a write to the API, and the
 * session cookie goes with it when that page is on the same site, such as another
 * subdomain of a custom domain. The browser says where the page was in
 * Sec-Fetch-Site and Origin, and no page can set either header itself.
 */
const ORIGIN = "https://agencyos.example.com";
const OTHER_SITE = "https://evil.example";
const SUBDOMAIN = "https://forum.agencyos.example.com";

type Init = { method?: string; headers?: Record<string, string>; body?: string };

const send = (pathname: string, init: Init = {}, origin = ORIGIN) =>
  middleware(new NextRequest(`${origin}${pathname}`, { method: "POST", ...init }));

const passedThrough = (response: Response) => response.headers.get("x-middleware-next") === "1";

const expectRefused = async (response: Response) => {
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({ error: "Forbidden" });
};

describe("a write to the API from a page on another origin", () => {
  it("is refused when its Origin is another site", async () => {
    await expectRefused(await send("/api/clients", { headers: { origin: OTHER_SITE } }));
  });

  it.each(["same-site", "cross-site", "none"])(
    "is refused when the browser sends Sec-Fetch-Site: %s",
    async (site) => {
      await expectRefused(await send("/api/clients", { headers: { "sec-fetch-site": site } }));
    },
  );

  it("is refused for a text/plain form on another subdomain that approves a policy gate", async () => {
    await expectRefused(await send("/api/policy-gates/gate-1/decision", {
      headers: { "content-type": "text/plain", origin: SUBDOMAIN, "sec-fetch-site": "same-site" },
      body: '{"decision":"approve","p":"="}',
    }));
  });

  it.each(["/api/projects/project-1/uat/sign-off", "/api/integrations/github/check"])(
    "is refused for %s, which reads no body",
    async (pathname) => {
      await expectRefused(await send(pathname, { headers: { origin: SUBDOMAIN, "sec-fetch-site": "same-site" } }));
    },
  );

  it.each(["PUT", "PATCH", "DELETE"])("is refused for %s as for POST", async (method) => {
    await expectRefused(await send("/api/tasks/task-1", { method, headers: { origin: OTHER_SITE } }));
  });

  it("is refused when its Origin is null, as from a sandboxed frame", async () => {
    await expectRefused(await send("/api/clients", { headers: { origin: "null" } }));
  });

  // A production server runs the middleware for a percent-encoded path and serves the route
  // the path decodes to, but nextUrl keeps the encoding
  // (node_modules/next/dist/server/next-server.js:435-441 and
  // node_modules/next/dist/server/lib/router-utils/filesystem.js:449-453).
  it.each(["/api%2Fclients", "/%61pi/policy-gates"])(
    "is refused at %s, which Next.js serves as the route its decoded path names",
    async (pathname) => {
      await expectRefused(await send(pathname, { headers: { origin: SUBDOMAIN, "sec-fetch-site": "same-site" } }));
    },
  );

  it("is refused when a route parameter decodes to a path under /api/webhooks/", async () => {
    const headers = { origin: SUBDOMAIN, "sec-fetch-site": "same-site" };

    await expectRefused(await send("/api/tasks/%2Fapi%2Fwebhooks%2Fstripe", { method: "PATCH", headers }));
  });
});

describe("the API check lets through", () => {
  it.each([
    ["Origin and Sec-Fetch-Site", { origin: ORIGIN, "sec-fetch-site": "same-origin" }],
    ["Origin only, as a browser without Sec-Fetch-Site sends it", { origin: ORIGIN }],
    ["Sec-Fetch-Site only", { "sec-fetch-site": "same-origin" }],
  ])("a write from AgencyOS's own page, with %s", async (_, headers) => {
    expect(passedThrough(await send("/api/clients", { headers }))).toBe(true);
  });

  // Next.js writes a loopback host as localhost in nextUrl (middleware.access.test.ts), so
  // this Origin never equals nextUrl.origin. Sec-Fetch-Site decides whenever it is sent.
  it("a write from AgencyOS's own page opened at 127.0.0.1", async () => {
    const local = "http://127.0.0.1:3000";
    const headers = { origin: local, "sec-fetch-site": "same-origin" };

    expect(passedThrough(await send("/api/clients", { headers }, local))).toBe(true);
  });

  it.each(["GET", "HEAD", "OPTIONS"])("%s from another site, which changes nothing", async (method) => {
    const headers = { origin: OTHER_SITE, "sec-fetch-site": "cross-site" };

    expect(passedThrough(await send("/api/clients", { method, headers }))).toBe(true);
  });

  it.each(["/api/webhooks/stripe", "/api/auth/signin/github"])(
    "a write from another site to %s, which has its own check",
    async (pathname) => {
      const headers = { origin: OTHER_SITE, "sec-fetch-site": "cross-site" };

      expect(passedThrough(await send(pathname, { headers }))).toBe(true);
    },
  );

  it("a write with neither header, as a server or a script sends it", async () => {
    expect(passedThrough(await send("/api/clients"))).toBe(true);
  });
});

describe("the middleware", () => {
  const api = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "app/api");
  const routeUrls = readdirSync(api, { recursive: true, encoding: "utf8" })
    .filter((file) => path.basename(file) === "route.ts")
    .map((file) => path.dirname(file).split(path.sep).map((segment) => (segment.startsWith("[") ? "example" : segment)))
    .map((segments) => `/api/${segments.join("/")}`)
    .sort();

  it("finds the API routes", () => {
    expect(routeUrls).toContain("/api/policy-gates/example/decision");
  });

  it.each(routeUrls)("runs for %s", (url) => {
    expect(unstable_doesMiddlewareMatch({ config, url })).toBe(true);
  });
});
