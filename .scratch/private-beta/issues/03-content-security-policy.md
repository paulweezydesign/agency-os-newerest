# 03 — The Content-Security-Policy limits framing only, not scripts

**What to build:** A Content-Security-Policy that limits where scripts, styles and other resources may come from, using a fresh nonce on every page request.

**Status:** needs-triage (the owner decides when: it makes every page render per request; options below)

**Found:** December 14, during the private-beta readiness work (response headers check).

**The fault.** `next.config.ts:5` sends the list in `src/lib/http/security-headers.ts:15-23` with every response (rule at `:29-31`). The only `Content-Security-Policy` is `frame-ancestors 'none'` (`security-headers.ts:19`), pinned by `src/lib/http/security-headers.test.ts:9-17` and checked on pages, API routes and static files (`security-headers.test.ts:25-44`). It stops other sites from framing AgencyOS. It does not limit scripts, styles, images, connections, `<object>`, `<base>` or form targets. The file says so on purpose (`security-headers.ts:6-8`), and `docs/ship-checklist.md:139` lists it under "Later work".

What a script-limiting policy would protect against here: if any stored text ever reached the page as HTML or script, a browser would run it with the operator's session, and could approve policy gates, request Deposits or read every Client. Today React escapes all rendered text, and the only raw HTML in `src/` is the theme script, a constant (`src/app/layout.tsx:29`, `src/lib/theme/theme-preference.ts:11-18`). Stored links are rendered as `href` (for example `src/app/dashboard/projects/[projectId]/page.tsx:245,257`), and their schema accepts any URL scheme (`src/lib/design-reviews/schemas.ts:13-14`), but React 19 replaces a `javascript:` URL with one that only throws (`node_modules/react-dom/cjs/react-dom-server.node.production.js:282-286`). So the policy is a second line of defence, not a fix for a known hole.

In the private beta: the gap exists, with no known way to exploit it. It matters more once outside text reaches the pages (tracker webhooks, AI agent output, the client portal).

**What a nonce-based policy needs** (Next.js 15 guide: https://nextjs.org/docs/15/app/guides/content-security-policy):
1. **Middleware on every page.** `src/middleware.ts:52` matches only `/dashboard/:path*` and `/portal/:path*`, and returns early for anything else (`src/middleware.ts:14-16`). The matcher must also cover `/`, `/signin`, `/pay/*` and the not-found page (the guide's matcher skips `api`, `_next/static`, `_next/image`, `favicon.ico` and prefetches). Generate a nonce per request, set the policy on both the request headers and the response, and keep the existing access checks for `/dashboard` and `/portal` unchanged.
2. **Dynamic rendering everywhere.** Next.js adds the nonce to its own scripts only while rendering a request; static pages get none. `/`, `/pay/thank-you`, `/pay/cancelled` and `not-found` are not marked `force-dynamic` today (only the pages listed by `grep -rn "force-dynamic" src/app` are).
3. **The theme script.** `src/app/layout.tsx:29` writes an inline `<script>`. It must carry the nonce: make the root layout async, read `x-nonce` from `headers()`, and pass `nonce` to the `<script>`. Reading `headers()` in the root layout also makes every page dynamic, which covers point 2.
4. **Styles.** No `style={...}` attribute and no inline `<style>` were found in `src/**/*.tsx`. The theme code sets `document.documentElement.style.colorScheme` from script (`theme-preference.ts:17`, `src/components/theme-toggle.tsx:36`); CSP does not block style changes made through the DOM. Use the guide's `style-src 'self' 'nonce-…'`, with `'unsafe-inline'` in development only.
5. **Keep `frame-ancestors 'none'`** and the other headers from `security-headers.ts`. Do not send two `Content-Security-Policy` headers with conflicting rules: move the CSP out of `next.config.ts` for pages, or keep `frame-ancestors 'none'` there for API routes and static files only.
6. **`form-action 'self'`** needs a browser check. GitHub sign-in starts with a same-origin `fetch` and then navigates (`src/app/signin/github-sign-in.ts:8-9`), so it should not be affected, but Chrome applies `form-action` to redirects after a form submission (https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/form-action).
7. **Vercel Preview toolbar** needs extra sources if it must keep working on Previews (`docs/private-beta-auth.md`, "Response headers").

**Options.**
1. **Nonce policy now (recommended before the client portal or any outside text source is switched on).** As above, in `src/middleware.ts`, `src/app/layout.tsx`, `src/lib/http/security-headers.ts` and their tests.
2. **Interim: add the directives that need no nonce** (`object-src 'none'; base-uri 'self'`) to the existing header now, and do option 1 later. Small, no rendering change.
3. **Leave as is for the beta** and keep it under "Later work".

**How to prove it.**
- New `src/middleware.csp.test.ts`: for `/`, `/signin`, `/dashboard` (with an operator token) and `/pay/thank-you`, the middleware response has a `Content-Security-Policy` with `script-src 'self' 'nonce-<n>' 'strict-dynamic'` and `frame-ancestors 'none'`, the request header `x-nonce` equals `<n>`, and two requests get different nonces.
- A render test of `src/app/layout.tsx` with `x-nonce` set: the theme `<script>` has `nonce="<n>"`.
- Update `src/lib/http/security-headers.test.ts` to the new split.
- On the hosted site: open every page with the browser console open and see no CSP violation; switch the theme and reload.

**Not in this ticket.** Hash-based policy with Subresource Integrity (experimental, webpack only in Next.js 15, per the same guide). `Strict-Transport-Security` (Vercel sends it). Report-only rollout (`Content-Security-Policy-Report-Only`) is a reasonable first step but needs a place to receive reports.
