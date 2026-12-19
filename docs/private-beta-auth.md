---
title: "Private-beta authentication configuration"
---

## Operator sign-in

AgencyOS uses Auth.js GitHub OAuth for private-beta operators. Authorization is **by immutable numeric GitHub account ID**, not GitHub username or email. Unknown accounts are denied. The allowlist is checked again every time a session is read; see [Removing an account](#removing-an-account) for what that means on Vercel. Only one tenant (`tenant-default`) is supported in this beta.

Create a GitHub OAuth App with the correct **private deployment** origin and callback URL `https://YOUR-PRIVATE-HOST/api/auth/callback/github`. Keep OAuth credentials and AUTH_SECRET only in a private deployment secret store, never in Git.

Required values:
- `AUTH_SECRET`: strong random server secret (replace the example)
- `AUTH_URL`: private deployment URL, e.g. `https://agencyos.example.com`
- `AUTH_GITHUB_ID`: GitHub OAuth App client ID
- `AUTH_GITHUB_SECRET`: GitHub OAuth App secret
- `AGENCYOS_GITHUB_ADMIN_IDS`: comma-separated numeric GitHub user IDs allowed as admins
- `AGENCYOS_GITHUB_OPERATOR_IDS`: comma-separated numeric GitHub user IDs allowed as operators

The admin allowlist takes precedence if an account appears in both. Never add arbitrary GitHub users to either list. Never derive roles or tenant IDs from user-supplied claims, public login names, or profile emails.

**Local-only demo login:** Set `AGENCYOS_ENABLE_DEMO_AUTH=true` only while `NODE_ENV=development` to opt into the original seed-password sign-in. It is never registered in production, even if the flag is set there. The login form never pre-fills passwords or publishes demo credential values. Do not connect a development-demo deployment to real client data.

**Client portal:** GitHub operator identities do not grant portal/client permissions. The old portal seed user is only accessible in explicit development-demo mode. Production client login/provisioning remains a later, separate security milestone; do not treat it as shipped.

## Local OAuth smoke test (no deployment required)

1. Register a **separate development OAuth App** on GitHub under **Settings → Developer settings → OAuth apps**. Set homepage to `http://localhost:3000` and authorization callback to `http://localhost:3000/api/auth/callback/github`.
2. Put the OAuth App client ID and secret in a local untracked `.env.local`. Set `AUTH_URL=http://localhost:3000`, `AUTH_SECRET` to a random secret of at least 32 characters, and `AGENCYOS_GITHUB_ADMIN_IDS` to **your own numeric GitHub account ID**. Leave `AGENCYOS_ENABLE_DEMO_AUTH=false`.
3. Start the app locally, open `http://localhost:3000/signin`, sign in as the allowlisted GitHub user, and verify the operator dashboard is available.
4. Sign out and verify unauthorized users cannot access operator routes. Remove your ID from the allowlist, restart, and verify the prior session no longer authorizes API calls.
5. Test that normal GitHub OAuth users not on the allowlist are denied: they land back on `/signin` with the alert "Sign-in was not completed or this GitHub account is not authorized." Keep the development OAuth credentials isolated from production and never commit them.

**Reverse proxy:** When deploying behind a trusted reverse proxy, Auth.js supports `AUTH_TRUST_HOST=true`; enable it only after configuring the proxy to sanitize forwarded host/protocol headers. Auth.js can infer this automatically on supported hosting providers. The app does not override this framework detection.

## What a hosted deployment accepts

This section and the four after it record an audit made on 2026-12-14 against Next.js 15.5.29, next-auth 5.0.0-beta.32 and @auth/core 0.41.3. It was done by reading the code and the installed libraries and by running the tests named below. Nothing here was checked on the hosted site.

### Seed passwords

The seed passwords are still in `src/lib/auth/seed-users.ts`, in server-only code. A production build cannot accept them. Four separate checks stand in the way:

1. `src/auth.ts:37` turns demo sign-in on only when `NODE_ENV` is `development` and the flag is `true` (`isLocalDemoAuthEnabled`, `src/lib/auth/operator-identity.ts:13`).
2. The password provider is added to Auth.js only then (`src/auth.ts:42`). Without it, a POST to `/api/auth/callback/credentials` ends in "provider not found" and no password is compared.
3. The `signIn` callback refuses a password sign-in unless demo sign-in is on (`src/auth.ts:74`).
4. A session whose source is `demo` gives no identity unless demo sign-in is on (`src/lib/auth/operator-identity.ts:78`). This runs on every session read (`src/auth.ts:87`) and in the page guard (`src/middleware.ts:20`). So a demo session made on a laptop is worth nothing on a production build, even when it was encrypted with the same `AUTH_SECRET`.

What `NODE_ENV` is on Vercel:

- The Build Command is a project setting, so Preview and Production deployments are built the same way. For a Next.js project Vercel uses the `build` script in `package.json` ([Vercel: Build Command](https://vercel.com/docs/builds/configure-a-build#build-command)). Here that script ends in `next build`. Vercel's documentation does not itself state a value for `NODE_ENV`.
- Next.js sets `NODE_ENV` to `production` for every command except `next dev`, unless it is already assigned ([Next.js: environment variables](https://nextjs.org/docs/15/app/guides/environment-variables#good-to-know)).
- In the installed Next.js, a `next build` replaces `process.env.NODE_ENV` in the app's own code with `"production"` whatever the variable is set to. The one exception is `experimental.allowDevelopmentBuild`, which `next.config.ts` does not set (`node_modules/next/dist/build/define-env.js`). This was read in the source. It was not checked by running a build.

So the seed passwords can be accepted only by a server started with `next dev`, or by a build made with `experimental.allowDevelopmentBuild`, and in both cases only with the flag set. Never host either.

Tests: `src/auth.access.test.ts` ("does not accept the seed password of …", "does not accept a session that local demo sign-in issued, under either cookie name", "gives no identity to a correctly encrypted demo session for …"), `src/middleware.access.test.ts` ("does not let the demo session of … in"), `src/app/access-inventory.access.test.ts` ("cannot make a hosted build a development build"), `src/lib/http/next-config-loader.access.test.ts` ("adds no Server Action origin and cannot build for development").

`src/demo-sign-in.access.test.ts` tries seven values of `NODE_ENV` (including `test`, unset, `Development` and `development ` with a trailing space) against nine values of the flag (including `TRUE`, `1` and ` true`), and `development` with every flag value except `true`. Password sign-in does not exist in any of them. It then sends seven shapes of session cookie for each seed account, all encrypted with the deployment's own `AUTH_SECRET`, with the seed IDs also written into the allowlist. None gives an identity on a production build, and none passes the page guard. The seed passwords, and a cookie shaped as local demo sign-in issues it, do work with `NODE_ENV=development` and the flag `true`, so the refusals are real. This file is the one that covers the Client seed account: the session test in `src/auth.access.test.ts` checks for an operator identity only, so it would pass for a Client session either way.

### Sign-in endpoints, and why there is no rate limiter

With GitHub as the only provider, Auth.js serves these paths under `/api/auth` (the list is the same in the installed `@auth/core/lib/utils/actions.js` and in the [Auth.js reference](https://authjs.dev/reference/core/types#authaction)):

| Path | Method | What it takes | What it does |
| --- | --- | --- | --- |
| `providers` | GET | nothing | Lists `github`. |
| `csrf` | GET | nothing | Issues a CSRF token and its cookie. |
| `session` | GET | the session cookie | Returns the session, or `null` without a valid cookie. For an account that is no longer allowed, the ID, role and tenant come back empty. |
| `session` | POST | CSRF token, session cookie | Re-issues the session. The token's identity fields cannot be changed this way. |
| `signin` | GET | nothing | Redirects to `/signin`. |
| `signin/github` | POST | CSRF token | Redirects the browser to GitHub. |
| `callback/github` | GET | GitHub's one-time `code`, the PKCE cookie | Exchanges the code with GitHub, then applies the allowlist. |
| `signout` | GET | nothing | Shows Auth.js's confirmation page. |
| `signout` | POST | CSRF token | Clears the session cookie. |
| `error` | GET | nothing | Redirects to `/signin?error=…`. |
| `verify-request` | GET | nothing | Shows Auth.js's built-in page. |
| `webauthn-options` | GET | nothing | Fails: no WebAuthn provider is registered. |

None of them takes a password or any other secret a person chooses, so there is nothing to guess and nothing for a sign-in rate limiter to protect. The password is entered at GitHub, not here. The values these paths do take are the session cookie (encrypted with `AUTH_SECRET`), the CSRF token (not a credential), and GitHub's one-time code, which is useless without the PKCE cookie this server gave the same browser. Without that cookie the callback stops before it asks GitHub anything.

No limiter was added. This answer depends on `AUTH_SECRET` being long and random, and it stops being true the day a password or email-link provider is added. Flooding these paths with requests is a separate matter from sign-in. On Vercel it is handled at the edge with a rate limiting rule, which the owner can add ([Vercel: WAF Rate Limiting](https://vercel.com/docs/vercel-firewall/vercel-waf/rate-limiting)). No such rule was checked.

Tests: `src/auth.access.test.ts` ("offers GitHub as the only way to sign in", "does not start without the CSRF token, and asks GitHub nothing without the PKCE cookie", "cannot be rewritten through the session update endpoint").

`src/auth.ts` sets `pages.error` to `/signin` (`src/auth.ts:58`), so a sign-in that Auth.js stops with an error ends on AgencyOS's own sign-in page with `?error=<code>`: an account that is not on the allowlist (`AccessDenied`), and a GitHub callback without its PKCE cookie, for example after more than 15 minutes at GitHub or in another browser (`Configuration`). Errors of the sign-in kind, such as a missing CSRF token (`MissingCSRF`), already went there through `pages.signIn`. The page shows one message for every code, "Sign-in was not completed or this GitHub account is not authorized.", so it does not tell an outsider which accounts exist. Tests: `src/auth.access.test.ts` ("issues no session to a GitHub account that is not on the allowlist", "does not start without the CSRF token, and asks GitHub nothing without the PKCE cookie"), `src/app/signin/sign-in-page.access.test.ts` ("says the same thing for every failed sign-in").

## Removing an account

The allowlist is read from the environment on every request:

- **Pages** under `/dashboard` and `/portal`: the page guard redirects to `/signin` (`src/middleware.ts:20`), and each page checks again when it renders.
- **API routes**: `auth()` runs the session callback (`src/auth.ts:87`). A removed account has no identity, so the route answers 401.
- **Server Actions**: the same `auth()` call inside the action. The action answers `Unauthorized` before it opens storage, and writes nothing.

In each case the next request after the environment changes is refused. Roles work the same way: moving an ID from one list to the other changes the role on the next request.

On Vercel the environment changes only with a new deployment ([Vercel: environment variables](https://vercel.com/docs/environment-variables)). So removing an account means: edit the variable, then redeploy. Two things follow:

- Until the new deployment is live, the old list still applies.
- Older deployments stay reachable at their own generated URLs and keep the list they were built with ([Vercel: response headers, `x-robots-tag`](https://vercel.com/docs/headers/response-headers#x-robots-tag)). A removed operator who kept a copy of their session cookie could present it there. Vercel's Standard Protection or All Deployments protection closes those URLs to the public ([Vercel: Deployment Protection](https://vercel.com/docs/deployment-protection)); deleting the old deployments does too. Only the owner can check which is in force.

Signing out clears the cookie in that browser. It does not cancel a copy of the cookie kept elsewhere ([Auth.js: session strategies](https://authjs.dev/concepts/session-strategies#jwt-session)). The cookie and the token in it expire 30 days after they are issued ([Auth.js: `session.maxAge`](https://authjs.dev/reference/core#maxage)). Pages, API routes and Server Actions read the session with `auth()`, which does not renew it (`node_modules/next-auth/lib/index.js`), and no page calls `/api/auth/session`. So in normal use a session ends 30 days after sign-in. But anyone holding a copy of the cookie can renew it for another 30 days with a GET to `/api/auth/session`, again and again; this was checked against the installed `@auth/core`. To cut off one account, remove it from the allowlist. To end every session, replace `AUTH_SECRET` and redeploy.

Tests: `src/auth.access.test.ts` ("is checked against the allowlist on every read, so removal ends it", "takes its role and tenant from the allowlist, never from the token"), `src/middleware.access.test.ts` ("stops letting an account in as soon as it leaves the allowlist").

## Session cookies and CSRF

`src/auth.ts` passes Auth.js three options only: `providers`, `pages` and `callbacks`. It sets no cookie option, no session option, no `trustHost` and no `skipCSRFCheck`, so the Auth.js defaults apply ([Auth.js: AuthConfig](https://authjs.dev/reference/core#authconfig)):

- The session is an encrypted token in a cookie, not a database row. On HTTPS the cookie is `__Secure-authjs.session-token` with `HttpOnly`, `Secure`, `SameSite=Lax` and `Path=/`.
- The CSRF cookie on HTTPS is `__Host-authjs.csrf-token`, with the same flags. Auth.js requires its token on every POST it handles for this app: starting sign-in, sign-out and session update.
- The GitHub round trip is protected by PKCE. The verifier is kept in an encrypted cookie that lasts 15 minutes.

Next.js protects Server Actions separately. They answer only to POST, and Next.js compares the `Origin` header with the host and aborts the request if they differ ([Next.js: data security](https://nextjs.org/docs/15/app/guides/data-security#allowed-origins-advanced)). `next.config.ts` adds no extra allowed origin. The two sign-out buttons are Server Actions, so they rely on this check.

API routes have no CSRF token. They rely on two things. The session cookie is `SameSite=Lax`, so a POST, PATCH or other write sent from another site arrives without it and gets 401. And no GET route changes anything: every GET handler was read for this audit and each one only reads.

"Another site" here is the browser's meaning: a different registrable domain. `vercel.app` is on the Public Suffix List, so every `*.vercel.app` address is its own site. On a custom domain, every subdomain of that domain is the same site and its pages would send the cookie. Most API routes read the body as JSON whatever its content type, so a form on such a subdomain could post to them. Do not serve anyone else's content from a subdomain of AgencyOS's custom domain.

Tests: `src/auth.access.test.ts` ("are left alone: src/auth.ts sets providers, pages and callbacks only", "protect the CSRF cookie with the __Host- prefix on HTTPS", "signs in allowlisted account … in the one tenant" for the session cookie's flags, "is ended by sign-out only with the CSRF token"), `src/app/access-inventory.access.test.ts` ("lets Server Actions be called from the app's own origin only"). The browser's side of this, real cookies over HTTPS, can be checked only on the hosted site.

## Who may call what

"Operator" means an admin or an agent operator. Every operator handler takes the tenant from the session and passes it to the service; none reads a tenant from the URL, the query or the body. "Client who owns the Project" means a Client user whose Client the Project belongs to. In this beta no hosted session can have the Client role. So the Client half of these rules cannot be used on the hosted site, and the two Client-only routes answer 401 or 403 to everyone there.

The same list, with the test that pins each rule, is in `src/app/access-inventory.access.test.ts`. That test fails when a `route.ts`, a `"use server"` file or a page appears that is not on it.

### HTTP routes

Paths are under `src/app/api/`; `route.ts` is the file in that folder. Line numbers were last checked on December 15, 2026, on the code merged to `main` in pull request #48.

| Route | Methods | Who | Checked at | Tenant scope |
| --- | --- | --- | --- | --- |
| `agents/[name]/chat` | POST | Operator | `route.ts:45`, `:60`, `:80` | `src/lib/agents/project-manager-chat-api.ts:249`, `src/lib/agents/teammate-chat-api.ts:92`, `route.ts:88` |
| `agents/[name]/history` | GET | Operator; 404 for a name no chat exists for | `src/lib/agents/agent-memory-api.ts:42`, called at `route.ts:15` | `src/lib/agents/agent-memory-api.ts:76`; the thread is named from the session's tenant and user only |
| `agents/[name]/memory` | GET | Operator; 404 for a name no chat exists for | `src/lib/agents/agent-memory-api.ts:42`, called at `route.ts:19` | `src/lib/agents/agent-memory-api.ts:76`; the thread is named from the session's tenant and user only |
| `agents/[name]/memory` | PATCH | Operator; 404 for a name no chat exists for. Changes only the session's own Client notes | `src/lib/agents/agent-memory-api.ts:42`, called at `route.ts:36` | `src/lib/agents/agent-memory-api.ts:140`; the record is named from the session's tenant and user only |
| `auth/[...nextauth]` | GET, POST | Public (sign-in itself) | Allowlist at `src/auth.ts:63` and `:87` | One fixed tenant, set by the allowlist |
| `clients` | GET, POST | Operator | `route.ts:13`, `:24` | `src/lib/clients/clients-api.ts:104`, `:65` |
| `clients/[clientId]` | GET | Operator | `route.ts:15` | `src/lib/clients/clients-api.ts:127` |
| `clients/[clientId]/pipeline` | POST | Operator | `route.ts:17` | `src/lib/client-pipeline/client-pipeline-api.ts:65` |
| `clients/[clientId]/projects` | GET, POST | Operator | `route.ts:18`, `:34` | `src/lib/projects/projects-api.ts:121`, `:85` |
| `clients/[clientId]/workflow` | GET, POST | Operator, and only while the dry-run workflow is switched on | `src/lib/client-pipeline/workflow-api.ts:15` | `workflow-api.ts:30`, `:50`, `:68`; the run must belong to the Client in the URL (`:51`) |
| `health` | GET | Public, by design | None | Reads no tenant data; answers one status word |
| `integrations/[integrationId]/check` | POST | Operator | `route.ts:13` | Reads no tenant data |
| `jobs/[jobId]` | GET | Operator; 404 for everyone while the job kickoff is off | `src/lib/jobs/jobs-api.ts:25`, called at `route.ts:13` | `src/lib/jobs/jobs-api.ts:98`; the Job is read with the session's tenant |
| `jobs/[jobId]/decision` | POST | Operator; 404 for everyone while the job kickoff is off | `src/lib/jobs/jobs-api.ts:25`, called at `route.ts:13` | `src/lib/jobs/jobs-api.ts:112`; the decision is recorded under the session's tenant |
| `monday-sync-logs` | GET | Operator | `route.ts:10` | `src/lib/monday-sync/sync-logs-api.ts:29` |
| `operator-pilot` | GET, POST | Operator; 404 for everyone while the pilot is off | `src/lib/operator-pilot/api.ts:87` | `api.ts:96`, `:113`, `:119` |
| `operator-pilot/[id]` | GET, PATCH | Operator; 404 for everyone while the pilot is off | `src/lib/operator-pilot/api.ts:87` | `api.ts:97`, `:138` |
| `policy-gates` | GET, POST | Operator | `route.ts:13`, `:30` | `src/lib/policy-gates/policy-gates-api.ts:97`, `:117` |
| `policy-gates/[gateId]/decision` | POST | Operator | `route.ts:14` | `src/lib/policy-gates/policy-gates-api.ts:165`, `:169`, `:176` |
| `projects/[projectId]` | GET | Operator | `route.ts:15` | `src/lib/projects/projects-api.ts:137` |
| `projects/[projectId]/agent-runs` | GET, POST | Operator of the one configured tenant and Project | `src/lib/agent-runs/agent-runs-api.ts:19`, `:24` | `agent-runs-api.ts:29` |
| `projects/[projectId]/artifacts` | GET, POST | Operator | `route.ts:18`, `:34` | `src/lib/project-artifacts/artifacts-api.ts:74`, `:107` |
| `projects/[projectId]/artifacts/send-sow` | POST | Operator | `route.ts:14` | `src/lib/project-artifacts/artifacts-api.ts:163` |
| `projects/[projectId]/budget-alerts` | GET | Operator | `route.ts:15` | `src/lib/projects/projects-api.ts:200`, `:207` |
| `projects/[projectId]/change-requests` | POST | Operator, or Client who owns the Project | `route.ts:15`; owner check at `src/lib/change-requests/change-requests-api.ts:67` | `change-requests-api.ts:38`, `:74` |
| `projects/[projectId]/change-requests/[changeRequestId]/decision` | POST | Operator, or Client who owns the Project | `route.ts:18`; owner check at `change-requests-api.ts:127` | `change-requests-api.ts:103`, `:132` |
| `projects/[projectId]/deposits` | POST | Operator | `route.ts:16` | `src/lib/stripe/deposits-api.ts:56` |
| `projects/[projectId]/design-reviews` | GET | Operator, or Client who owns the Project | `route.ts:19`; owner check at `src/lib/design-reviews/design-reviews-api.ts:114` | `design-reviews-api.ts:97`, `:119` |
| `projects/[projectId]/design-reviews` | POST | Operator | `route.ts:36` | `design-reviews-api.ts:67` |
| `projects/[projectId]/design-reviews/[reviewId]/decision` | POST | Client who owns the Project | `route.ts:17`; owner check at `design-reviews-api.ts:144` | `design-reviews-api.ts:151` |
| `projects/[projectId]/github` | POST | Operator | `route.ts:14` | `src/lib/projects/projects-api.ts:232` |
| `projects/[projectId]/jobs` | GET, POST | Operator; 404 for everyone while the job kickoff is off | `src/lib/jobs/jobs-api.ts:25`, called at `route.ts:13`, `:23` | `src/lib/jobs/jobs-api.ts:84`, `:63` |
| `projects/[projectId]/spend` | POST | Operator | `route.ts:15` | `src/lib/projects/projects-api.ts:165` |
| `projects/[projectId]/tasks` | GET, POST | Operator | `route.ts:18`, `:34` | `src/lib/tasks/tasks-api.ts:109`, `:77` |
| `projects/[projectId]/uat` | GET | Operator, or Client who owns the Project | `route.ts:20`, `:30`; owner check at `route.ts:40` | `route.ts:24`, `:45` |
| `projects/[projectId]/uat` | POST | Operator | `route.ts:52` | `route.ts:66` |
| `projects/[projectId]/uat/sign-off` | POST | Client who owns the Project | `route.ts:15`; owner check at `route.ts:26` | `route.ts:34` |
| `evals/pm` | GET, POST | Operator | `src/lib/evals/pm-evals-api.ts:43`, `:64`, called at `route.ts:13`, `:21` | `pm-evals-api.ts:45`, `:85` |
| `rag/ingest`, `rag/query` | POST | Operator | `src/lib/rag/rag-api.ts:58`, `:100` | `rag-api.ts:83`, `:117` |
| `sync-logs` | GET | Operator | `route.ts:10` | `src/lib/linear/sync-logs-api.ts:29` |
| `tasks/[taskId]` | PATCH | Operator | `route.ts:15` | `src/lib/tasks/tasks-api.ts:134` |
| `webhooks/linear` | POST | Anyone may send; applied only when signed with the Linear secret. 503 until the secret is set | `route.ts:14`, `src/lib/linear/linear-webhook-api.ts:98` | The Task is found by its Linear issue ID and changed within that Task's tenant |
| `webhooks/monday` | POST | Anyone may send; applied only when signed with the Monday.com secret. 503 until it is set | `route.ts:18`, `src/lib/monday-sync/monday-webhook-api.ts:129` | The Task is found by its Monday.com item ID and changed within that Task's tenant |
| `webhooks/stripe` | POST | Anyone may send; applied only when signed with the Stripe secret. 503 until it is set | `route.ts:12`, `src/lib/stripe/webhook-api.ts:105` | The Deposit request is found by its Checkout Session ID and credited within its own tenant |

For most rows the route checks first and the handler it calls checks again before it touches the service. The two UAT routes do the whole check in `route.ts`.

Tests: `src/app/api/session-route-access.test.ts` (24 route files), `src/app/api/remaining-route-access.access.test.ts` (workflow, operator pilot, agent runs, knowledge base), `src/app/api/integrations/[integrationId]/check/route.test.ts`, the three `src/app/api/webhooks/*/route.test.ts` files, `src/app/api/health/route.test.ts` and `src/auth.access.test.ts`.

### Server Actions

A Server Action is a public POST endpoint. Anyone who has its ID can call it with any arguments, from any page, so the check has to be inside the action. Each action below calls `auth()` and then checks the session with `getApiSessionAccessError` (`src/lib/auth/api-session-access.ts`), the same check the API routes make, before it opens its service. A caller who is not an operator gets `Unauthorized` or `Forbidden`, and the server opens no database connection. The action then hands the session to the same handler its API route uses, and the handler checks again. Line numbers were last checked on December 18, 2026.

| File under `src/app/dashboard/` | Action | Who | Checked first at (action) | Checked again at (handler) | Tenant scope |
| --- | --- | --- | --- | --- | --- |
| `clients/actions.ts` | `createClientAction` | Operator | `actions.ts:24` | `src/lib/clients/clients-api.ts:49` | `clients-api.ts:66` |
| `clients/[clientId]/actions.ts` | `createProjectAction` | Operator | `actions.ts:25` | `src/lib/projects/projects-api.ts:78` | `projects-api.ts:86` |
| `policy-gates/actions.ts` | `requestClientEmailGateAction` | Operator | `actions.ts:35` | `src/lib/policy-gates/policy-gates-api.ts:108` | `policy-gates-api.ts:117` |
| `policy-gates/actions.ts` | `decidePolicyGateAction` | Operator | `actions.ts:75` | `policy-gates-api.ts:152` | `policy-gates-api.ts:165`, `:169`, `:176` |
| `projects/[projectId]/actions.ts` | `createTaskAction` | Operator | `actions.ts:74` | `src/lib/tasks/tasks-api.ts:70` | `tasks-api.ts:78` |
| `projects/[projectId]/actions.ts` | `updateTaskStatusAction` | Operator | `actions.ts:107` | `tasks-api.ts:127` | `tasks-api.ts:135` |
| `projects/[projectId]/actions.ts` | `recordProjectSpendAction` | Operator | `actions.ts:130` | `src/lib/projects/projects-api.ts:158` | `projects-api.ts:166` |
| `projects/[projectId]/actions.ts` | `requestDepositAction` | Operator | `actions.ts:164` | `src/lib/stripe/deposits-api.ts:39` | `deposits-api.ts:56` |
| `projects/[projectId]/actions.ts` | `bindGithubRepoAction` | Operator | `actions.ts:196` | `projects-api.ts:225` | `projects-api.ts:233` |
| `projects/[projectId]/actions.ts` | `createArtifactAction` | Operator | `actions.ts:243` | `src/lib/project-artifacts/artifacts-api.ts:98` | `artifacts-api.ts:108` |
| `projects/[projectId]/actions.ts` | `sendSowAction` | Operator | `actions.ts:271` | `artifacts-api.ts:156` | `artifacts-api.ts:164` |

Three more actions are written inside pages. Each only calls Auth.js:

| File | What it does | Who |
| --- | --- | --- |
| `src/app/dashboard/page.tsx` | Signs the caller out | Public: it can only clear the caller's own cookie |
| `src/app/(portal)/layout.tsx` | Signs the caller out | Public, as above |
| `src/app/signin/page.tsx` | Submits the local demo sign-in form | Public. On a production build the password provider does not exist, so the call ends at the sign-in page (read in `node_modules/next-auth/lib/actions.js`; the tests cannot load that file) |

Server Actions check access in the same order as the API routes: first the session, then storage. A refused caller reads and writes nothing, and cannot make the server open a database connection. `requestClientEmailGateAction` checks the caller before it checks the email, so a refused caller learns nothing about why an email would be refused.

Test: `src/app/dashboard/server-actions.access.test.ts` runs all ten actions as an anonymous caller, a session with no tenant, a Client and an unknown role. For each it checks that no service getter is called (so no storage is opened), that no service method, audit append, `revalidatePath` or `redirect` is called, and that the action returns exactly `{ error: "Unauthorized" }` or `{ error: "Forbidden" }` (`updateTaskStatusAction` returns nothing). It also sends `requestClientEmailGateAction` an email that could never be sent and checks that a refused caller still gets the refusal. It then runs each as an admin and as an agent operator and checks that the service receives the session's tenant, not the one in the form. For the four actions whose service writes an audit entry (create Client, create Project, record spend, bind GitHub repo), it also checks that the service is told the caller's role and a correlation id, and that the action itself appends nothing to the audit log, so a write cannot leave two entries.

### Pages

Four pages are public: `/`, `/signin`, `/pay/thank-you` and `/pay/cancelled`. Every other page is under `/dashboard` or `/portal`, behind the page guard, and checks the session again itself.

`/dashboard/audit-log` shows the audit log. It is an operator page: an admin or an agent operator sees it. Anyone else (signed out, a Client, an unknown role) is sent to `/signin` before the log is opened, as on the other dashboard pages (`src/app/dashboard/audit-log/page.tsx:19`), and the handler it calls checks again (`src/lib/agent-action-logs/audit-log-api.ts:64`). It lists the entries of the session's tenant only (`audit-log-api.ts:75`); no tenant is read from the address. The dashboard links to it once, after "Policy gates".

Tests: `src/middleware.access.test.ts`, `src/app/access-inventory.access.test.ts` ("pages"), `src/app/dashboard/audit-log/page.test.ts` ("sends … to sign in without opening the log", "shows only the session tenant's entries").

## Response headers

`next.config.ts` sends five headers with every response, pages, API routes and static files alike. Next.js applies these headers before it looks for a page or a file in `public` ([Next.js: headers](https://nextjs.org/docs/15/app/api-reference/config/next-config-js/headers)). The list is in `src/lib/http/security-headers.ts`.

| Header | Value | Why |
| --- | --- | --- |
| `X-Frame-Options` | `DENY` | No site can show AgencyOS in a frame, so nobody can be tricked into clicking Approve in the approval queue. |
| `Content-Security-Policy` | `frame-ancestors 'none'` | The same rule in its current form. Browsers that know it use it and ignore `X-Frame-Options`. |
| `X-Content-Type-Options` | `nosniff` | The browser uses the declared content type and does not guess. |
| `Referrer-Policy` | `strict-origin-when-cross-origin` | Another site sees only the origin a visitor came from, never the path. |
| `Permissions-Policy` | `camera=(), microphone=(), geolocation=()` | AgencyOS uses none of these, so they are off. |

None of these changes how AgencyOS's own pages load or run. These were checked by reading the code and the vendors' documentation, not in a browser:

- The theme's inline script in `src/app/layout.tsx` still runs, because the policy has no `script-src`.
- Stripe Checkout and GitHub sign-in are full-page redirects to Stripe and GitHub and back, not frames. `/pay/thank-you` and `/pay/cancelled` are ordinary pages that Stripe sends the browser to.
- The Vercel Toolbar and Comments on Preview deployments load as a script from `vercel.live` that runs inside the page. Vercel lists the policy directives a site has to open for them: `script-src`, `connect-src`, `img-src`, `frame-src`, `style-src` and `font-src` ([Vercel: Toolbar and Content Security Policy](https://vercel.com/docs/vercel-toolbar/managing-toolbar#using-a-content-security-policy)). This policy sets none of them. `frame-ancestors` and `X-Frame-Options` only stop other sites from showing AgencyOS in a frame. Whether the toolbar works can be confirmed only on a Preview.

The Content-Security-Policy has that one directive and no other. A policy that limits scripts needs a nonce on the inline scripts Next.js writes into each page, which takes middleware and dynamic rendering ([Next.js: Content Security Policy](https://nextjs.org/docs/15/app/guides/content-security-policy)). That is later work.

`next.config.ts` also sets `poweredByHeader: false`, so pages do not carry `X-Powered-By: Next.js`.

`Strict-Transport-Security` is not set by the app. Vercel sends it on every deployment: `max-age=63072000` on a custom domain, with `includeSubDomains; preload` added on `*.vercel.app` ([Vercel: Encryption](https://vercel.com/docs/cdn-security/encryption#support-for-hsts)). On another host it would have to be added.

`next.config.ts` imports the list from `./src/lib/http/security-headers`. The config loader in the installed Next.js resolves that path against the working directory, not against the config file (`node_modules/next/dist/build/next-config-ts/require-hook.js`). So `next build`, `next dev` and `next start` must run from the project root. They do: npm runs package scripts from the package's root folder ([npm: scripts](https://docs.npmjs.com/cli/v10/using-npm/scripts)), and Vercel builds with the `build` script. Pointing Next.js at the project from another folder fails with "Cannot find module".

Tests: `src/lib/http/security-headers.test.ts` pins the list and uses Next.js's own matcher to check that pages, API routes and static files all get it. `src/lib/http/next-config-loader.access.test.ts` loads `next.config.ts` with the loader `next build` uses and checks the rule and the `poweredByHeader` setting; it fails if the file stops loading that way, which the first test cannot see. Whether the headers arrive in a browser can be checked only on the hosted site.

## Security verification before release

A ticked item is proven by the code and the named test. An unticked item needs the hosted site or the owner; the reason is given.

- [x] Confirm unlisted GitHub IDs cannot sign in or access operator APIs. `src/auth.access.test.ts`: "issues no session to a GitHub account that is not on the allowlist" and "is no identity for an account that is not on the allowlist, whatever the token claims". `src/app/api/session-route-access.test.ts`: "returns 401 without initializing storage for an anonymous caller".
- [x] Confirm both admin and operator roles map to the correct fixed tenant. `src/auth.access.test.ts`: "signs in allowlisted account 42 as admin in the one tenant" and "signs in allowlisted account 43 as agent-operator in the one tenant".
- [x] Confirm GitHub allowlist removal revokes an existing session. `src/auth.access.test.ts`: "is checked against the allowlist on every read, so removal ends it". `src/middleware.access.test.ts`: "stops letting an account in as soon as it leaves the allowlist".
- [ ] After removing an account on Vercel, redeploy, then confirm that older deployments are not publicly reachable (Deployment Protection is on, or they are deleted). This is a Vercel setting; see [Removing an account](#removing-an-account).
- [x] Confirm `AGENCYOS_ENABLE_DEMO_AUTH=true` cannot activate demo auth in production. `src/auth.access.test.ts`: "does not accept the seed password of admin@agencyos.local" (and the other two seed accounts) and "gives no identity to a correctly encrypted demo session for user-admin" (and user-operator). `src/middleware.access.test.ts`: "does not let the demo session of user-admin in" (and the other two). `src/demo-sign-in.access.test.ts`: every `NODE_ENV` and flag value tried, and seven cookie shapes for each of the three seed accounts, the Client included.
- [x] Confirm the sign-in form does not expose credentials. `src/app/signin/sign-in-page.access.test.ts`: "offers GitHub only: no password field and no demo form", "names no seed account or password", and, for the local demo form itself, "shows the demo form with empty fields and names no seed account or password".
- [ ] Test OAuth callback, CSRF/session cookies, and sign-out on the actual HTTPS staging origin. This needs a browser, the real GitHub OAuth App and the hosted site. Include one sign-in attempt with a GitHub account that is not on the allowlist. The same flow passes locally against a scripted GitHub in `src/auth.access.test.ts`.
- [x] Verify every protected API rejects anonymous and client-role requests. `src/app/api/session-route-access.test.ts`, `src/app/api/remaining-route-access.access.test.ts` and `src/app/dashboard/server-actions.access.test.ts`; `src/app/access-inventory.access.test.ts` fails if a route or action file is not listed there with a test that imports it. Routes meant for a Client accept a Client for their own Project only.
- [ ] Set explicit `AUTH_URL` and hardened proxy configuration; do not enable host trust on untrusted inbound headers. These are deployment settings. The code sets no `trustHost` (`src/auth.access.test.ts`: "are left alone: src/auth.ts sets providers, pages and callbacks only").
- [ ] Confirm in a browser that the five response headers arrive on the hosted site. See [Response headers](#response-headers).
- [ ] Run `npm run typecheck && npm test && npm run lint && npm run build` on a clean checkout before merging. Not run for this audit; only the test files named here, the typecheck and the linter on the changed files were run.
- [ ] Verify tenant isolation, audit trails, OAuth credentials/secret rotation and rollback. Tenant scope at the route and action level is covered above. Secret rotation and rollback are done on the hosted site by the owner.
