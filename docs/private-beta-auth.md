# Private-beta authentication configuration

## Operator sign-in

AgencyOS uses Auth.js GitHub OAuth for private-beta operators. Authorization is **by immutable numeric GitHub account ID**, not GitHub username or email. Unknown accounts are denied. Changing the allowlist revokes access on the next server-side session check. Only one tenant (`tenant-default`) is supported in this beta.

Create a GitHub OAuth App with the correct **private deployment** origin and callback URL `https://YOUR-PRIVATE-HOST/api/auth/callback/github`. Keep OAuth credentials and AUTH_SECRET only in a private deployment secret store, never in Git.

Required values:
- `AUTH_SECRET`: strong random server secret (replace the example)
- `AUTH_URL`: private deployment URL, e.g. `https://agencyos.example.com`
- `AUTH_GITHUB_ID`: GitHub OAuth App client ID
- `AUTH_GITHUB_SECRET`: GitHub OAuth App secret
- `AGENCYOS_GITHUB_ADMIN_IDS`: comma-separated numeric GitHub user IDs allowed as admins
- `AGENCYOS_GITHUB_OPERATOR_IDS`: comma-separated numeric GitHub user IDs allowed as operators

The allowlists take the **numeric account ID** (the `id` field from `https://api.github.com/users/<login>`), not the GitHub login and not the OAuth App client ID (`Ov23li…`/`Iv1.…`). Non-numeric entries are silently ignored; if no valid ID remains, the server logs an `[auth]` warning at startup and every GitHub sign-in is denied. `AUTH_SECRET` must be a separately generated random value — never reuse the OAuth App secret.

The admin allowlist takes precedence if an account appears in both. Never add arbitrary GitHub users to either list. Never derive roles or tenant IDs from user-supplied claims, public login names, or profile emails.

**Local-only demo login:** Set `AGENCYOS_ENABLE_DEMO_AUTH=true` only while `NODE_ENV=development` to opt into the original seed-password sign-in. It is never registered in production, even if the flag is set there. The login form never pre-fills passwords or publishes demo credential values. Do not connect a development-demo deployment to real client data.

**Client portal:** GitHub operator identities do not grant portal/client permissions. The old portal seed user is only accessible in explicit development-demo mode. Production client login/provisioning remains a later, separate security milestone; do not treat it as shipped.

## Local OAuth smoke test (no deployment required)

1. Register a **separate development OAuth App** on GitHub under **Settings → Developer settings → OAuth apps**. Set homepage to `http://localhost:3000` and authorization callback to `http://localhost:3000/api/auth/callback/github`.
2. Put the OAuth App client ID and secret in a local untracked `.env.local`. Set `AUTH_URL=http://localhost:3000`, `AUTH_SECRET` to a random secret of at least 32 characters, and `AGENCYOS_GITHUB_ADMIN_IDS` to **your own numeric GitHub account ID**. Leave `AGENCYOS_ENABLE_DEMO_AUTH=false`.
3. Start the app locally, open `http://localhost:3000/signin`, sign in as the allowlisted GitHub user, and verify the operator dashboard is available.
4. Sign out and verify unauthorized users cannot access operator routes. Remove your ID from the allowlist, restart, and verify the prior session no longer authorizes API calls.
5. Test that normal GitHub OAuth users not on the allowlist are denied. Keep the development OAuth credentials isolated from production and never commit them.

**Reverse proxy:** When deploying behind a trusted reverse proxy, Auth.js supports `AUTH_TRUST_HOST=true`; enable it only after configuring the proxy to sanitize forwarded host/protocol headers. Auth.js can infer this automatically on supported hosting providers. The app does not override this framework detection.

## Security verification before release

- [ ] Confirm unlisted GitHub IDs cannot sign in or access operator APIs.
- [ ] Confirm both admin and operator roles map to the correct fixed tenant.
- [ ] Confirm GitHub allowlist removal revokes an existing session.
- [ ] Confirm `AGENCYOS_ENABLE_DEMO_AUTH=true` cannot activate demo auth in production.
- [ ] Confirm the sign-in form does not expose credentials.
- [ ] Test OAuth callback, CSRF/session cookies, and sign-out on the actual HTTPS staging origin.
- [ ] Verify every protected API rejects anonymous and client-role requests.
- [ ] Set explicit `AUTH_URL` and hardened proxy configuration; do not enable host trust on untrusted inbound headers.
- [ ] Run `npm run typecheck && npm test && npm run lint && npm run build` on a clean checkout before merging.
- [ ] Verify tenant isolation, audit trails, OAuth credentials/secret rotation and rollback.
