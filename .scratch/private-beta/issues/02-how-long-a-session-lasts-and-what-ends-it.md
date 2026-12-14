# 02 — A copied session cookie can be renewed for ever, and the runbook says a session lasts "30 days without use"

**What to build:** Give an operator session a hard limit counted from sign-in, one that a request to `/api/auth/session` cannot extend, and make the runbook say what the code does.

**Status:** needs-triage (the owner picks the limit and whether to cap renewal at all; options below)

**Found:** December 14, during the private-beta readiness work (session check).

**What was suspected, and is not the case.** It was suspected that the allowlist is checked only at sign-in, so a removed operator keeps working until the token expires. It is checked on every request:
- The Auth.js `session` callback re-reads `AGENCYOS_GITHUB_ADMIN_IDS` and `AGENCYOS_GITHUB_OPERATOR_IDS` on every session read (`src/auth.ts:85-98`, `src/lib/auth/operator-identity.ts:61-76`). Every route handler, page and Server Action gets its identity from `auth()`, so a removed id has no identity there.
- The page guard does the same for every `/dashboard` and `/portal` request (`src/middleware.ts:18-25`, `src/lib/auth/middleware-session.ts:17-22`).
- Role and tenant come from the allowlist, never from the token (`src/auth.access.test.ts:281`). Removal ending a live session is pinned at `src/auth.access.test.ts:264-272`.

The one delay is outside the code: the lists are environment variables, so the change applies when a deployment built after it is live (`docs/runbooks.md:155`).

**The fault.** `src/auth.ts` sets no `session` option (pinned: `src/auth.access.test.ts:321-324`), so the Auth.js defaults apply: JWT strategy, `maxAge` 30 days (`node_modules/@auth/core/lib/init.js:38,75-76`; https://authjs.dev/reference/core#session). Each time the token is encoded it gets a fresh `iat` and `exp` = now + 30 days (`node_modules/@auth/core/jwt.js:10-21`).

Two paths read a session, and they behave differently:
- **In-app reads never renew.** All 62 `auth()` calls in `src/` take no arguments; that path calls `getSession` and drops any cookie it would set (`node_modules/next-auth/lib/index.js:7-35`, `57-63`). The page guard reads with `getToken` (`src/lib/auth/read-session-token.ts:9-14`), which writes no cookie. Nothing in `src/` uses `SessionProvider`, `useSession` or fetches `/api/auth/session`. So for the operator using the app, a session ends 30 days after GitHub sign-in, used or not.
- **`/api/auth/session` always renews.** The Auth.js route is live (`src/app/api/auth/[...nextauth]/route.ts`). A GET there decodes the cookie, runs the `jwt` callback, which returns the token unchanged (`src/auth.ts:76-84`), re-encodes it with a new 30-day `exp` and sets the cookie again (`node_modules/@auth/core/lib/actions/session.js:21-53`). It does this whether or not the id is still listed; the identity check happens only in the `session` callback. A POST to the same path with the CSRF token does the same (the re-issued cookie is visible in `src/auth.access.test.ts:290-303`).

So anyone holding a copy of the cookie can keep it alive indefinitely with one GET every 30 days, as long as the operator stays listed and `AUTH_SECRET` is unchanged. `docs/private-beta-auth.md:97` already says this. `docs/runbooks.md:175` does not: it says an existing session keeps working "for up to 30 days without use (the Auth.js default; the app sets no other)". For the operator, it is 30 days from sign-in; for a copied cookie, there is no limit.

What ends a session today: signing out in that browser (`src/auth.access.test.ts:306-319`; a copy elsewhere is not affected); 30 days without a request to `/api/auth/session`; removing the id from both lists and redeploying (`docs/runbooks.md:157-161`); emptying both lists (`docs/runbooks.md:173`); or replacing `AUTH_SECRET` and redeploying, which signs everyone out (`docs/runbooks.md:174`). There is no way to end one listed operator's session (for example after a stolen laptop) without removing that operator from the list or signing everyone out.

In the private beta: yes. Worst outcome: someone who once copies the operator's session cookie (from a shared machine, a backup, malware) has the operator's full access for as long as they like, unnoticed, until the operator is delisted or `AUTH_SECRET` is replaced. Getting the cookie in the first place still needs access to the operator's browser: it is `HttpOnly` and `Secure` (`src/auth.access.test.ts:240`).

**The fix.** A shorter `maxAge` alone does not close this: each renewal grants a fresh `maxAge`. A hard limit needs the sign-in time inside the token. Options:
1. **Hard limit from sign-in (recommended).** In the `jwt` callback (`src/auth.ts:76-84`), when `user && account` set `token.signedInAt` (seconds). In `resolveActiveSessionIdentity` (`src/lib/auth/operator-identity.ts:61`), return `null` when `signedInAt` is missing or older than the limit; this covers `auth()` and the page guard, which both call it. Optionally have the `jwt` callback return `null` once over the limit, so Auth.js clears the cookie (`session.js:54-55`). Add `signedInAt` to `SignedSessionIdentity` (`operator-identity.ts:43-48`) and to the `JWT` type (`src/auth.ts:28-35`). Every session issued before the deploy has no `signedInAt` and ends at once: the operator signs in again. Limit: the owner's choice; 7 days costs one GitHub sign-in a week. Optionally also set `session: { maxAge }` to the same value, which then needs `src/auth.access.test.ts:324` updated.
2. **Docs only.** Correct `docs/runbooks.md:175` to "30 days from sign-in for the operator; a copied cookie can be renewed indefinitely through `/api/auth/session`", and accept the risk for the beta.
3. **Sliding sessions** (renew on use from middleware). Lengthens a stolen cookie's life further. Not recommended.

Whichever option: fix `docs/runbooks.md:175`, and update `docs/private-beta-auth.md:97` if the behaviour changes.

**How to prove it.**
- `src/auth.access.test.ts`: mint a GitHub session for listed id 42 with `signedInAt` older than the limit (the file's `session(...)` helper takes extra claims, `:261-262`) and assert `identity(...)` is `null`; then GET `/api/auth/session` with it and assert the re-issued cookie (if any) still gives no identity. Fails today, because the claim is ignored and the renewed cookie works. A fresh `signedInAt` still gives the admin identity.
- The existing tests that mint GitHub tokens without the claim must be given one, or they will fail by design: `src/auth.access.test.ts`, `src/middleware.access.test.ts`, `src/lib/auth/operator-identity.test.ts`, `src/lib/auth/middleware-session.test.ts`, `src/lib/auth/read-session-token.test.ts`, `src/demo-sign-in.access.test.ts` (each has `authSource: "github"` tokens). Decide whether demo tokens get the same limit.
- On the hosted site: sign in, then check the session cookie's expiry in the browser's developer tools; after the deploy, an old session sends the operator to `/signin`.

**Not in this ticket.** Revoking one operator's session without a redeploy (needs server-side session state, such as a database session strategy or a token deny-list). Older deployments that keep their old allowlist at their own URLs (`docs/private-beta-auth.md:95`, Deployment Protection).
