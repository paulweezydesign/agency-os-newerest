# Production build check

`node scripts/prod-check/run.mjs --out <folder>` builds one commit of AgencyOS the way a deployment does (`next build`, `NODE_ENV=production`), starts it with `next start` on a fresh local database, and checks it over HTTP. It answers the questions the unit tests can only infer: does the production build really refuse the demo accounts, do the headers really arrive, are the pages really rendered for each request, and does a signed-in operator really get their data back after a restart.

It does not replace the same checks on the hosted site. It cannot see Vercel's settings, the real GitHub sign-in, HTTPS cookies or the real database.

## What it checks

It builds the committed tree of `HEAD` (or of `--commit <id>`), not the working tree, in a temporary folder. The build and the server get a fixed, small environment: a random `AUTH_SECRET`, the check's own database, one GitHub account id on the admin allowlist, no key for any outside service, and `AGENCYOS_ENABLE_DEMO_AUTH=true`, the one flag a careless deployment might carry.

1. **The build.** `next build` succeeds. Every route is rendered per request, never once at build time: a page built once would carry no nonce, and its Content-Security-Policy would block its scripts. No seed password, read from `src/lib/demo/demo-credentials.ts`, is in any file under `.next/server` or `.next/static`, or in any of the app's own files that the build's `.nft.json` traces list, which a deployment copies into its server functions.
2. **Signed out.**
   - `GET /api/health` answers `200 {"status":"ok"}` and is not cached; other methods get 405.
   - The five security headers arrive on a page, an API route and a static file, and no `X-Powered-By` header is sent.
   - The page's Content-Security-Policy is exactly the production nonce policy of `src/middleware.ts`, every script on it carries that request's nonce, and a second request gets a new one; the API route and the static file only forbid framing.
   - The sign-in page has no password form, Auth.js lists no password provider, and a seed password gets no session.
   - Dashboard and portal pages redirect to sign-in, operator API routes answer 401 (reads, and writes to Clients, agent chat and the knowledge base), and the public pages open.
   - The three webhook routes answer 503 while their secrets are unset.
3. **Sessions that must be refused.** Each one is sent to sign-in and gets 401 from the API: a GitHub account that is not on the allowlist, a local demo session of the seed admin, and a session encrypted with another secret. The first two are encrypted with the build's own `AUTH_SECRET`, as a real one would be.
4. **Signed in as the allowlisted account.** The check makes the session cookie itself, shaped as Auth.js stores it after a GitHub sign-in; no request goes to GitHub.
   - The session is an admin in the one tenant, and the dashboard pages render.
   - A Client created through the API comes back from the API and shows on the Clients page.
   - The connections page shows every service as not connected, and each connection test refuses and names the missing variables without calling the service.
   - Agent chat and the knowledge base refuse at once and name `OPENAI_API_KEY`, instead of answering an empty reply.
5. **After a restart.** The server is stopped and started again on the same database: the health check answers and the Client is still there with its contact email.
6. **The log.** The server wrote no error or warning line, other than the two Auth.js writes for what the check itself provokes: the refused seed password and the session encrypted with another secret.

## Run it

It needs a local MongoDB on loopback, named by `MONGODB_TEST_URI` (a database name containing `test`, no credentials). It makes its own database on that server, `agency_prodcheck_test_<random>`, and drops only that one at the end.

```bash
MONGODB_TEST_URI=mongodb://127.0.0.1:27017/agencyos_test node scripts/prod-check/run.mjs --out /tmp/prod-check
```

It prints one line per check, `PASS` or `FAIL` with what it saw, and writes `results.json`, `build.log` and `server.log` to the folder. The exit code is 0 only when every check passed and everything was cleaned up. A run takes two to three minutes, most of it the build.

It refuses to run in a hosted or CI shell, or against a database that is not on loopback. It always stops the server, drops its database and removes its temporary folder, also on failure and on Ctrl+C.

The build uses the font stand-in from `scripts/workflow-demo/fonts.cjs`, so it does not download Google Fonts. Vercel's own build of the same commit is the proof that the real fonts load.
