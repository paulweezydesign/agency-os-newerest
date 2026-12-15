# 04 — The API's write routes rely on SameSite=Lax alone against cross-site requests

**What to build:** Make the `/api` routes that change data refuse a request that another site's page made the operator's browser send, whatever the cookie does. Defence in depth: the session cookie already blocks this from other registrable domains.

**Status:** needs-triage (defence in depth; the owner picks where the check lives and when; recommendation below)

**Found:** December 14, during the private-beta readiness work (request hardening check).

**What stops it today.** The session cookie. `src/auth.ts` sets no cookie option (pinned: `src/auth.access.test.ts:321-324`), so Auth.js issues `__Secure-authjs.session-token` with `SameSite=Lax` (`node_modules/@auth/core/lib/utils/cookie.js:52`; pinned for a real sign-in at `src/auth.access.test.ts:240`). A `Lax` cookie is not sent on a cross-site POST, PUT or DELETE, including a top-level form submission (https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Set-Cookie#lax). The two-minute exception for POST applies only when `Lax` is the browser's default, not when it is set explicitly, as here (same page). So a page on another site gets 401 from every session route. No GET route changes anything (`docs/private-beta-auth.md`, "Session cookies and CSRF").

Server Actions are out of scope: Next.js accepts them only by POST and aborts one whose `Origin` does not match the host (https://nextjs.org/docs/app/guides/data-security#allowed-origins-advanced). `next.config.ts` adds no extra origin (`src/lib/http/next-config-loader.access.test.ts:24-29`).

**The gap.** Almost nothing else checks:
- No route reads `Origin` or `Sec-Fetch-Site`. Only the operator pilot checks `Content-Type`: its handler answers 415 to a POST or PATCH that is not `application/json` (`src/lib/operator-pilot/api.ts:103-106`), so `/api/operator-pilot` and `/api/operator-pilot/[id]` are already closed to a form post. No other route checks it (`grep -rni "content-type" src/app/api --include=route.ts` finds only a response header in `src/app/api/agents/[name]/chat/route.ts:28`).
- `src/middleware.ts:52` does not run on `/api`.
- Routes parse the body with `request.json()` whatever its content type, for example `src/app/api/clients/route.ts:29` and `src/app/api/policy-gates/[gateId]/decision/route.ts:20`. `Request.json()` ignores `Content-Type` (checked in Node: a `text/plain` body `{"decision":"approve","p":"="}` parses to `{ decision: "approve", p: "=" }`). An HTML form with `enctype="text/plain"` can produce exactly that body without a preflight, and the zod schemas drop unknown keys (`src/lib/policy-gates/policy-gates-api.ts:43-45`).
- Two write routes read no body at all, so a content-type check would not cover them: `src/app/api/projects/[projectId]/uat/sign-off/route.ts:12` (portal only; no hosted account has the Client role) and `src/app/api/integrations/[integrationId]/check/route.ts:11`.

"Cross-site" is by registrable domain. Every `*.vercel.app` address is its own site, but on a custom domain every subdomain is the same site and sends a `Lax` cookie (`docs/private-beta-auth.md:113`). A page on such a subdomain could post a `text/plain` form to, for example, `/api/policy-gates/<id>/decision` with `{"decision":"approve"}` and the operator's browser would send the session.

In the private beta: no, as long as it runs on `*.vercel.app` or a custom domain with nothing else on its subdomains. Worst outcome, if a subdomain ever serves someone else's content: a forged approval of a policy gate, a Client or Task created or changed, a Deposit requested, all as the operator.

**The fix.** Options:
1. **Origin check in middleware (recommended).** Extend the matcher at `src/middleware.ts:52` to `/api/:path*`. For any method other than GET, HEAD and OPTIONS on `/api/*`, except `/api/auth/*` (Auth.js has its own CSRF token) and `/api/webhooks/*` (server-to-server, signed): answer 403 `{ "error": "Forbidden" }` when `Sec-Fetch-Site` is present and is not `same-origin`, or when `Origin` is present and differs from `request.nextUrl.origin`. Let requests with neither header through (non-browser clients; they carry no cookie a browser was tricked into sending). Keep the page-guard logic for `/dashboard` and `/portal` as it is.
2. **Also require `Content-Type: application/json`** before `request.json()` in each route. The operator pilot already does this (`src/lib/operator-pilot/api.ts:103-106`); copy it. Every in-app caller already sends the header (`src/app/dashboard/agents/agent-chat.tsx:53-54`, `src/app/dashboard/clients/[clientId]/run-pipeline-form.tsx:32`, `src/app/dashboard/operator-pilot/pilot-forms.tsx:31` and the others found by `grep -rn "method: \"POST\"" src --include=*.tsx`). Touches about 20 route files and misses the body-less routes, so only as an addition to option 1.
3. **Leave it, and keep "never serve other content from a subdomain"** as the rule (already in `docs/private-beta-auth.md:113` and `docs/ship-checklist.md`, "Later work").

**How to prove it.** New `src/middleware.api-origin.test.ts` calling the exported `middleware`:
- POST `/api/clients` with `Origin: https://evil.example` → 403; with `Sec-Fetch-Site: same-site` → 403; with `Origin` equal to the app's origin and `Sec-Fetch-Site: same-origin` → passes through (`NextResponse.next`).
- GET `/api/clients` with a foreign `Origin` → passes through.
- POST `/api/webhooks/stripe` and `/api/auth/signin/github` with a foreign `Origin` → passes through.
- POST with neither header → passes through.
Then on the hosted site: an in-app action that uses the API (agent chat, run pipeline) still works.

**Not in this ticket.** Server Actions (Next.js checks them). The Auth.js routes (CSRF token, `src/auth.access.test.ts:246-256`, `306-319`). Webhook signature checks. Changing the cookie to `SameSite=Strict`, which can leave the operator looking signed out when they arrive from a link in another site (GitHub, Stripe, email); it needs its own decision and browser check.
