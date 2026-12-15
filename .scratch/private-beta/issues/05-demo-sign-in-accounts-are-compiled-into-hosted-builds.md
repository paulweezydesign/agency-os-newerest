# 05 — The demo sign-in passwords are compiled into the hosted server bundle

**What to build:** Keep the local demo passwords out of production builds, so they exist only where demo sign-in can be used.

**Status:** needs-triage (low priority: the passwords cannot be used on a hosted build; the owner decides whether the tidy-up is worth doing)

**Found:** December 14, during the private-beta readiness work (sign-in check).

**The fault.** `src/lib/auth/seed-users.ts:18-44` holds three demo accounts with their passwords in plain text (`admin@agencyos.local`, `operator@agencyos.local`, `client@agencyos.local`, each with a short `<role>-dev` password). The same module also holds things production needs: `DEFAULT_TENANT_ID` (`:1`), `SEED_CLIENT_ID` (`:4`) and `findSeedClientIdForUser` (`:54-55`). So it is imported unconditionally on the server:
- `src/auth.ts:5` (`findSeedUser`), loaded by the Auth.js route and by every `auth()` call;
- `src/lib/auth/operator-identity.ts:1` (`seedUsers`);
- `src/middleware.ts:5`, `src/lib/auth/api-session-access.ts:3`, both portal pages, `src/lib/portal/*`, and the change-request, design-review and UAT handlers.

The existing production build in this working tree (`.next`, built December 10) has the passwords in `.next/server/src/middleware.js`, the edge chunk the middleware uses, and several route bundles, including `.next/server/app/api/auth/[...nextauth]/route.js`. They are not in `.next/static` (the browser bundles).

**What an attacker could do with them: nothing, on a hosted build.** Password sign-in exists only when `NODE_ENV` is exactly `development` and `AGENCYOS_ENABLE_DEMO_AUTH` is exactly `true` (`src/lib/auth/operator-identity.ts:13-14`, `src/auth.ts:37,42`). `next build` replaces `process.env.NODE_ENV` with `"production"` unless `experimental.allowDevelopmentBuild` is set, and it is not (`src/lib/http/next-config-loader.access.test.ts:24-29`). Even with a password, the `signIn` callback refuses credentials unless demo sign-in is on (`src/auth.ts:74`), and a session whose source is `demo` gives no identity on a production build (`src/lib/auth/operator-identity.ts:78-90`). Pinned by `src/auth.access.test.ts:153-203` and `src/demo-sign-in.access.test.ts`, and checked live by `scripts/prod-check/checks.mjs:59-65`. The only way to use them on a host is to run `next dev` there with the flag on, which `docs/private-beta-auth.md` ("Seed passwords") forbids.

Are they real-looking credentials someone might reuse? No. The addresses are on `.local`, which is not a public domain, and the passwords are obvious placeholders. Their only risk is that they are in a deployed artifact: someone who reads the server bundle or a log of it learns three strings that unlock nothing.

In the private beta: the strings ship, the sign-in that would accept them does not. Worst outcome: a reviewer or scanner flags "hard-coded password in production bundle", and time is spent proving it harmless.

**The fix.** Options:
1. **Split the module (recommended, small).** Keep ids, roles, tenant and the Client link in `src/lib/auth/seed-users.ts`, without passwords. Move the passwords to `src/lib/demo/demo-credentials.ts` and load it from the `authorize` function in `src/auth.ts:47-52` with `await import(...)` inside the `demoEnabled` branch. `demoEnabled` comes from a function call (`src/auth.ts:37`), which the bundler cannot fold, so a dynamic import behind it is still emitted as its own chunk under `.next/server`. Guard the import with the literal `process.env.NODE_ENV === "development"` (which `next build` replaces, so the branch is dead code) as well as `demoEnabled`, and confirm by grepping a fresh `next build` output.
2. **Read demo passwords from a local environment variable** (for example in `.env.local`), so no password is in the repository at all. Needs a line in the local setup docs.
3. **Leave it** (`wontfix`), relying on the four checks above.

Any option must also move three readers that parse the passwords out of the text of `src/lib/auth/seed-users.ts` with a regular expression: `scripts/prod-check/config.mjs:135-141` (used by `scripts/prod-check/run.mjs:112` for the live check that a seed password is refused), `scripts/ui-check/config.mjs:116-125` (used by `scripts/ui-check/run.mjs:57` and `scripts/ui-check/smoke/run.mjs:34` to sign in locally), and their tests `src/lib/prod-check/prod-check-config.test.ts:122-124` and `src/lib/ui-check/ui-check-config.test.ts:87-92`. Point them at the new file.

**How to prove it.**
- Existing tests keep passing: `src/auth.access.test.ts`, `src/demo-sign-in.access.test.ts`, `src/app/signin/sign-in-page.access.test.ts` (they read the passwords from `seedUsers`; point them at the new module).
- New check in the production build step: after `next build`, no file under `.next/server` or `.next/static` contains any demo password (read them from the new module, do not write them in the check). Fails today.

**Not in this ticket.** The seed Client link (`findSeedClientIdForUser`), which production code uses for the portal; see ticket 07 for the example Client it creates.
