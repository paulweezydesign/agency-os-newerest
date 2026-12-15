# 01 — A refused GitHub sign-in lands on Auth.js's own error page, not AgencyOS's

**What to build:** Send every Auth.js sign-in error to AgencyOS's sign-in page, which already shows one plain message for any failed sign-in, instead of Auth.js's built-in error page.

**Status:** resolved (December 15: every Auth.js error page now redirects to `/signin`)

**Found:** December 14, during the private-beta readiness work (sign-in and access check).

**The fault.** `src/auth.ts:58` sets `pages: { signIn: "/signin" }` and no `pages.error`. When the `signIn` callback refuses a GitHub account that is not on the allowlist (`src/auth.ts:68`), Auth.js throws `AccessDenied` (`node_modules/@auth/core/lib/actions/callback/index.js:405`) and redirects to `config.pages.error ?? "/api/auth/error"` (`node_modules/@auth/core/index.js:135-137`). With no `pages.error` the browser lands on `/api/auth/error?error=AccessDenied`, pinned by `src/auth.access.test.ts:215`.

That page is rendered by Auth.js (`node_modules/@auth/core/lib/pages/error.js:17-21`): status 403, Auth.js's own styling, the heading "Access Denied" and "You do not have permission to sign in." It is not quite a dead end: it has a "Sign in" button to `/api/auth/signin`, which Auth.js redirects to `/signin` because `pages.signIn` is set (`node_modules/@auth/core/lib/pages/index.js:53-61`). But it is not AgencyOS's page, it does not say AgencyOS, and it does not say what to do.

The same applies to every error of kind `error`, not only `AccessDenied`. A GitHub callback that arrives without its PKCE cookie (for example after more than 15 minutes on GitHub, or in another browser) lands on `/api/auth/error?error=Configuration`, a 500 page reading "There is a problem with the server configuration. Check the server logs" (`error.js:12-16`; pinned at `src/auth.access.test.ts:254`).

Errors of kind `signIn` (for example `MissingCSRF`) already go to `/signin` (`src/auth.access.test.ts:253`).

AgencyOS's own page already handles this. `src/app/signin/page.tsx:25-29` shows "Sign-in was not completed or this GitHub account is not authorized." for any `error` value. `src/app/signin/sign-in-page.access.test.ts:44-49` pins that `AccessDenied` and `Configuration` get the same text, so the page does not tell an outsider which accounts exist.

In the private beta: yes. Anyone who opens the hosted site and signs in with a GitHub account that is not listed sees this, and so does the operator after a stale callback. Worst outcome: confusion and a page that looks like a server fault. No access is granted and nothing leaks.

**The fix.** In `src/auth.ts:58`, set `pages: { signIn: "/signin", error: "/signin" }`. Auth.js then redirects to `/signin?error=<code>` (`node_modules/@auth/core/index.js:135-137`; documented at https://authjs.dev/guides/pages/error, which lists `Configuration`, `AccessDenied`, `Verification` and `Default`). `/signin` needs no session, so sending errors there cannot loop. (The loop guard at `index.js:93-101` applies only to configuration errors found before a request is handled; it is not involved here.) Keep the single message; do not add a per-code message, because the page test pins one message on purpose.

**How to prove it.**
- `src/auth.access.test.ts`: change the expected `location` at lines 170, 215 and 254 from `${HOSTED_ORIGIN}/api/auth/error?error=…` to `${HOSTED_ORIGIN}/signin?error=…`. They fail today and pass after the fix. The test at line 324 (`["callbacks", "pages", "providers"]`) is unchanged, because `pages` is already passed.
- `src/app/signin/sign-in-page.access.test.ts` stays as it is and must still pass.
- On the hosted site: sign in with a GitHub account that is not on the allowlist and see the AgencyOS sign-in page with the alert and the "Continue with GitHub" button.

**Not in this ticket.** Telling a refused person how to get added (contact, account id); the page deliberately says the same thing for every failure. After the fix, a GET to `/api/auth/error` typed by hand also redirects to `/signin?error=…` (`node_modules/@auth/core/lib/pages/index.js:120-126`); nothing links to it. `src/lib/prod-check/prod-check-checks.test.ts:61` uses the old URL in a scripted stand-in server; the prod check itself only asks whether a session cookie was issued (`scripts/prod-check/checks.mjs:59-65`), so neither needs to change. Note that `src/app/signin/page.tsx` has uncommitted edits from other work in progress (labels only); do not touch them.

## Comments

- December 15: `src/auth.ts:58` now sets `pages: { signIn: "/signin", error: "/signin" }`, so a refused GitHub account, a callback without its PKCE cookie and a seed password on a production build land on `/signin?error=<code>`, which shows the one message "Sign-in was not completed or this GitHub account is not authorized." Pinned by `src/auth.access.test.ts` ("issues no session to a GitHub account that is not on the allowlist", "does not start without the CSRF token, and asks GitHub nothing without the PKCE cookie", "does not accept the seed password of …"), whose expected `location` changed from `/api/auth/error?error=…` to `/signin?error=…`; those five cases failed before the config change. `src/app/signin/sign-in-page.access.test.ts` is unchanged and passes. `src/app/signin/page.tsx` had no uncommitted edits when this was built, and was not touched. Still to do by hand on the hosted site: the refused-account sign-in in `docs/ship-checklist.md`.
