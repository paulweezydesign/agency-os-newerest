# 13 — Opened at 127.0.0.1, the page guard redirects to localhost

**What to build:** Make the browser smoke test run on the address the page guard redirects to, so checks 1.7 and 8.2 test the app rather than this local quirk. The app itself needs no change for the beta; the hosted site is not affected.

**Status:** resolved (December 14: the check now opens the app at localhost; the middleware test pins the cause)

**Found:** December 14, during the private-beta readiness work (browser smoke test, checks 1.7 and 8.2).

**The fault.**
- The page guard builds every redirect from `request.nextUrl.origin` (`src/middleware.ts:30`, `src/middleware.ts:41`).
- Next.js rewrites a loopback host in `nextUrl` to `localhost`: `NextURL` replaces `127.x.x.x` and `[::1]` with `localhost` (`node_modules/next/dist/server/web/next-url.js:15-17`, Next.js 15.5.29). Checked directly: `new NextRequest("http://127.0.0.1:3000/dashboard").nextUrl.origin` is `http://localhost:3000`, and `NextResponse.redirect` built from it sends `Location: http://localhost:3000/signin`.
- Building the URL from the `Host` header instead would not help: the middleware adapter parses the `Location` header back through `NextURL` and writes it out again (`node_modules/next/dist/server/web/adapter.js:342-357`), so a `127.0.0.1` address becomes `localhost` there too. Only the undocumented internal variable `__NEXT_NO_MIDDLEWARE_URL_NORMALIZE` skips both rewrites.
- Who meets it: anyone who opens a local run at `http://127.0.0.1:<port>`. A signed-out visit to `/dashboard` or `/portal`, or a Client-role visit to `/dashboard` (`src/lib/auth/portal-access.ts:56-57`), is sent to `http://localhost:<port>/...`. That is a different origin, so the session cookie set for `127.0.0.1` is not sent and the person looks signed out.
- Why the smoke test meets it: it starts `next dev --hostname 127.0.0.1` and uses `http://127.0.0.1:<port>` as the app address (`scripts/ui-check/app.mjs:31`, `:36`), with `AUTH_URL` set to the same address (`scripts/ui-check/config.mjs:109`). Check 1.7 expects the Client's redirect to `/portal` on the origin it asked (`scripts/ui-check/smoke/checks.mjs:119-130`) and sees `localhost`. The browser refuses every request to another origin (`scripts/ui-check/checks/console.mjs:41-45`), so the `localhost` redirect is also counted by 8.2 (`scripts/ui-check/smoke/run.mjs:163-166`).
- Not the cause: sign-out and sign-in. Auth.js builds its action URL from `AUTH_URL` when it is set, else from the `Host` header (`node_modules/@auth/core/lib/utils/env.js:66-87`), and `signOut` redirects to the address it gets back (`node_modules/next-auth/lib/actions.js`, `signOut`). Neither goes through `NextURL`, so they stay on `127.0.0.1`. `src/auth.ts:104` sets no `trustHost`. Page-level guards call `redirect()` with a relative path (for example `src/app/(portal)/portal/page.tsx:17-19`), which the browser resolves on the address it is on.

**Hosted site.** Not affected. The rewrite matches only loopback names (`next-url.js:15`); a custom domain or a `vercel.app` address is kept (checked: `https://<name>.vercel.app/dashboard` keeps its origin). The guard redirects to the host the browser asked for, whether `AUTH_URL` is set or not. A separate hosted risk is opening the `vercel.app` address while `AUTH_URL` names the custom domain: sign-in then finishes on the custom domain and the `vercel.app` tab stays signed out. That is a deployment choice, covered by step 3 of the ten-minute check (`docs/ship-checklist.md:93`) and by `AUTH_URL` in `docs/ship-checklist.md:65`.

**In the private beta:** local runs only. Worst outcome: a developer or the smoke test sees a sign-in loop or a false failure on `127.0.0.1`. The documented local address is already `http://localhost:3000` (`docs/private-beta-auth.md:25-27`, `docs/ship-checklist.md:156`).

**The fix.** In the harness, use `localhost` as the app address:
- `scripts/ui-check/app.mjs:36`: return `url: http://localhost:<port>`. Keep `--hostname 127.0.0.1` at `:31` or change it to `localhost`; check which one the browser reaches (Chromium tries both `::1` and `127.0.0.1` for `localhost`).
- `scripts/ui-check/config.mjs:109`: `AUTH_URL: http://localhost:<port>`.
- The loopback lists already accept `localhost` (`scripts/ui-check/config.mjs:23`, `scripts/ui-check/smoke/loopback.cjs:3`).
- Update `scripts/ui-check/smoke/README.md` if it names the address.

Alternatives, not recommended: set `__NEXT_NO_MIDDLEWARE_URL_NORMALIZE` (internal to Next.js, could change without notice); or stop redirecting in `src/middleware.ts` and let each page redirect with a relative path (moves the allowlist recheck out of the one place that guards every page).

**How to prove it.**
- In `src/middleware.access.test.ts`, add a case that pins the cause: a request to `http://127.0.0.1:3000/dashboard` with no cookie answers with `Location` `http://localhost:3000/signin?callbackUrl=%2Fdashboard`. It passes today and documents why the harness uses `localhost`; if a Next.js upgrade changes it, it fails and the note in `docs/ship-checklist.md:156` can go.
- Run the smoke test after the harness change: 1.7 and 8.2 pass.

**Not in this ticket.** Choosing the beta's one production address and setting `AUTH_URL` (`docs/ship-checklist.md:57`, `:65`). Removing the local note at `docs/ship-checklist.md:156`, which stays true for anyone who opens `127.0.0.1` by hand.

## Comments

- The UI check and the smoke test open the app at `http://localhost:<port>` with `AUTH_URL` on the same address (`scripts/ui-check/app.mjs`, `scripts/ui-check/config.mjs`); `next dev` still listens on `127.0.0.1`, which `localhost` resolves to here, and the browser still refuses every other origin, `127.0.0.1` included. `src/middleware.access.test.ts` has the case that pins the redirect from `127.0.0.1` to `localhost`.
- Smoke test on 94ad112 plus these changes: 42 checks, 0 failed (1.7 and 8.2 pass, and 8.1 still finds no request from the app's server to a host other than loopback). The full UI check on the same tree: 208 page checks, 0 findings.
