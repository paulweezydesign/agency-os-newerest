# 17 — Connections page

**What to build:** An Agent operator can see which outside services are connected and test each one.

**Blocked by:** every adapter (01–08, 12)

**Status:** done (pull request #38, merged December 10)

**Owns:** `src/app/dashboard/connections/`, `src/app/api/integrations/`, `src/lib/integrations/connection-checks.ts` and its test, the dashboard navigation link to the new page, and `src/lib/design-reviews/design-reviews-api.ts` with its test (one change, below).

- `/dashboard/connections` lists every service from the registry (`listIntegrations()` in `src/lib/integrations/registry.ts`): what it is for, connected or not, and the variable names still missing. Never a value.
- A test button per connected service runs its `verify…Connection` through an operator-only API route and shows the account it reached or the reason it failed. It sends, creates and bills nothing.
- Connection tests that exist (grep for `export const verify`): `verifyResendConnection` (`src/lib/email/resend-http-client.ts`), `verifySlackConnection` (`src/lib/slack/slack-http-client.ts`), `verifyFigmaConnection` (`src/lib/figma/figma-http-client.ts`), `verifyGitHubConnection` (`src/lib/github/github-http-client.ts`), `verifyLinearConnection` (`src/lib/linear/linear-http-client.ts`), `verifyMondayConnection` (`src/lib/monday-sync/monday-http-client.ts`), `verifyOpenAiConnection` (`src/lib/rag/openai-embedding-client.ts`), and the Stripe one in `src/lib/stripe/stripe-http-client.ts`. Exa has no free identity call, and the three webhook secrets cannot be tested without an event: show those as connected or not, with no test button.
- Each check passes the configured values from `readIntegration` to the verify function. Errors are shown with the message the adapter produced, which already names variables and never values.
- Say on the page that a changed environment variable takes effect after the server restarts or redeploys. The Project Manager and teammate agents keep the clients they were built with until then.
- `src/lib/design-reviews/design-reviews-api.ts` answers 400 for every `FigmaAttachError`, including "Figma deep-link is not connected". Answer 503 when `findIntegrationError(error)` is an `IntegrationNotConfiguredError` (the service attaches the original error as `cause`).

- [ ] An operator sees the page; a Client and an anonymous visitor do not, and the API route refuses them before reading any configuration
- [ ] No credential value reaches the browser or the API response (assert it in a test with placeholder credentials stubbed in the environment)
- [ ] A test button never runs for a service that is not connected
- [ ] Both themes and keyboard navigation work
- [ ] Own tests, `npx tsc --noEmit` and `npx eslint` on the owned files pass
