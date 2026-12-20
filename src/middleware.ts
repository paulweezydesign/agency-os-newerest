import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { readAuthSessionToken } from "@/lib/auth/read-session-token";
import { resolveDashboardAccessForRole } from "@/lib/auth/portal-access";
import { findSeedClientIdForUser } from "@/lib/auth/seed-users";
import { resolvePortalAccess } from "@/lib/auth/portal-access";
import { toMiddlewareAuthSession } from "@/lib/auth/middleware-session";
import { pageContentSecurityPolicy } from "@/lib/http/security-headers";

const SAFE_METHODS = ["GET", "HEAD", "OPTIONS"];
// Auth.js requires its own CSRF token there, and webhooks are sent by servers and signed.
const CHECKED_ELSEWHERE = ["/api/auth/", "/api/webhooks/"];

// Next.js also serves a route at a percent-encoded path that decodes to it (/api%2Fclients,
// /%64ashboard), and nextUrl keeps the encoding: the API check and the page guard decode it.
const decodePathname = (pathname: string) => {
  try {
    return decodeURIComponent(pathname);
  } catch {
    return pathname;
  }
};

/**
 * A write to the API that the browser sent for a page on another origin. Sec-Fetch-Site
 * decides whenever the browser sends it: Next.js writes a loopback host as localhost in
 * nextUrl, so the Origin of a page opened at 127.0.0.1 never equals nextUrl.origin. A
 * request with neither header passes: browsers send an Origin with every write from
 * another origin, so it did not come from such a page.
 */
const isCrossOriginApiWrite = (request: NextRequest, pathname: string) => {
  if (SAFE_METHODS.includes(request.method)) return false;
  if (CHECKED_ELSEWHERE.some((prefix) => pathname.startsWith(prefix))) return false;
  const site = request.headers.get("sec-fetch-site");
  if (site !== null) return site !== "same-origin";
  const origin = request.headers.get("origin");
  return origin !== null && origin !== request.nextUrl.origin;
};

/**
 * Lets the page render under a Content-Security-Policy with a nonce made for this request.
 * Next.js reads the nonce from the policy on the request and writes it on its own
 * scripts; the root layout reads it from x-nonce. Both replace whatever the browser sent.
 */
const renderPage = (request: NextRequest) => {
  const nonce = btoa(crypto.randomUUID());
  const policy = pageContentSecurityPolicy(nonce, process.env.NODE_ENV === "development");
  const headers = new Headers(request.headers);
  headers.set("x-nonce", nonce);
  headers.set("content-security-policy", policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("content-security-policy", policy);
  return response;
};

export const middleware = async (request: NextRequest) => {
  const { pathname } = request.nextUrl;
  const routedPathname = decodePathname(pathname);
  if (routedPathname.startsWith("/api/")) {
    // Each route checks the session itself.
    return isCrossOriginApiWrite(request, routedPathname)
      ? NextResponse.json({ error: "Forbidden" }, { status: 403 })
      : NextResponse.next();
  }

  const isDashboard = routedPathname.startsWith("/dashboard");
  const isPortal = routedPathname.startsWith("/portal");

  if (!isDashboard && !isPortal) {
    return renderPage(request);
  }

  const token = await readAuthSessionToken(request, process.env.AUTH_SECRET);
  // Recheck the active allowlist on every protected page request.
  const session = toMiddlewareAuthSession(token, {
    environment: process.env.NODE_ENV,
    demoFlag: process.env.AGENCYOS_ENABLE_DEMO_AUTH,
    adminIds: process.env.AGENCYOS_GITHUB_ADMIN_IDS,
    operatorIds: process.env.AGENCYOS_GITHUB_OPERATOR_IDS,
  });

  if (isDashboard) {
    const access = resolveDashboardAccessForRole(session);
    if (access.status === "redirect") {
      const url = new URL(access.to, request.nextUrl.origin);
      if (access.to === "/signin") {
        url.searchParams.set("callbackUrl", pathname);
      }
      return NextResponse.redirect(url);
    }
    return renderPage(request);
  }

  const access = resolvePortalAccess(session, findSeedClientIdForUser);
  if (access.status === "redirect") {
    const url = new URL(access.to, request.nextUrl.origin);
    if (access.to === "/signin") {
      url.searchParams.set("callbackUrl", pathname);
    }
    return NextResponse.redirect(url);
  }

  return renderPage(request);
};

// Every page and API route. The files Next.js serves itself get their policy from next.config.ts.
export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
