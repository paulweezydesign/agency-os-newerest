# 18 — Guard test, seed and demo scripts, documentation

**What to build:** The rule is enforced and written down.

**Blocked by:** all other packages (01–17, 19)

**Status:** done (pull request #38, merged December 10)

**Owns:** `src/lib/integrations/no-stand-ins.test.ts`, `src/lib/demo/`, `scripts/demo.mjs`, `scripts/seed.mjs`, `package.json` (the `demo` and `seed` scripts only), `docs/adr/0010-*.md`, `docs/integrations.md`, `docs/webhook-safety.md`, `docs/architecture.md`, `docs/plan.md`, `docs/workflows.md`, `docs/runbooks.md`, `docs/release-v1.md` (the stand-in blocker line), `README.md`, `CONTEXT.md`, `.env.example`, and the dead code listed below.

- A guard test fails when a non-test source file imports a `*.fake` module or anything under a `testing/` directory, or constructs an in-memory repository.
- `npm run demo` and `npm run seed` today run in-memory scenarios inside the test runner. Make what they do match their names, or rename them.
- Docs that still describe stand-ins: `docs/runbooks.md` (the integration table, the Figma seed key `AbCdEf123`, the Slack mock line), `docs/workflows.md` (Figma "mocked in v1", `npm run demo` in-memory), `docs/architecture.md` (the in-memory paragraph and the data section), `docs/plan.md` (the "what is real today" table and Slice K's stand-in item), `README.md` (the "Where it stands" paragraph), `docs/webhook-safety.md` (routes no longer answer 503 in every runtime).
- The per-service credential requirements and live checks the package reviews found are collected in `/tmp/claude-0/s/001571369537/scratchpad/followups.md`. Use them for `docs/integrations.md`, and check each against the adapter code.
- Dead code to remove, each confirmed unused by grep first: `rejectUnconfiguredWebhook` (`src/lib/webhooks/runtime-policy.ts`); `src/app/api/webhooks/webhook-routes.test.ts` (each route now has its own test; move any case not covered there before deleting); `StripeClient.constructWebhookEvent` and its parts in `src/lib/stripe/stripe-client.ts`, `stripe-client.fake.ts` and `get-stripe-client.ts`, since the route verifies with `constructStripeWebhookEvent`; fakes that no test imports any more (for example `src/lib/monday-sync/monday-client.fake.ts`).
- `src/lib/demo/demo-paths.ts` and `seed-data.ts` are runtime-located but build in-memory scenarios and import `effects.fake.ts`. Either make them test-only (and make the npm scripts say so) or rebuild them on the real services against `MONGODB_URI`. The guard test must pass without exceptions for them.
- `CONTEXT.md`: add "Deposit request" (the stored Checkout link and amount for an approved Deposit, credited by the Stripe webhook) and "Connections page" if the glossary style fits.
- Setup facts the reviews established, to put in `docs/integrations.md` (check each against the code):
  - Stripe: create the event destination in the snapshot format with `checkout.session.completed` and `checkout.session.async_payment_succeeded`; a thin destination is acknowledged and ignored, so no Deposit is ever credited. A restricted key with Checkout Sessions write is enough.
  - Monday.com: only a webhook created with `create_webhook` using the monday app's OAuth token is signed; one added from the board's Integrations center is refused. A reverse proxy in front of AgencyOS must pass the original Host header. Use a separate monday app, so a separate Signing Secret, per deployment. Status labels must already exist on the column.
  - Linear: personal API key sent without "Bearer"; the team UUID; subscribe the webhook to Issue events.
  - GitHub: fine-grained token with Contents and Pull requests read and write on the bound repositories; try the pull request flow on a scratch repository first (GitHub does not document opening a pull request whose only commit is empty).
  - Resend: a sending-access key is enough; the sender must be on a domain verified in Resend.
  - Slack: bot token with chat:write, bot invited to the channel.
  - Figma: personal access token with file_metadata:read and current_user:read; expires within 90 days.
  - Exa: no connection test (every call is billed).
  - Changing a variable takes effect after a restart or redeploy.
- `docs/webhook-safety.md`: document each route's responses (503 without its secret, 413, 401, 400, 409 while another delivery applies the same event, 200 applied, ignored or duplicate) and the focused regression command with the new test files.
- `docs/plan.md`: update the "what is real today" table and Slice K, and add a progress-log row for 2026-12-10 with the database verification in `/tmp/claude-0/s/001571369537/scratchpad/followups.md` (MongoDB 8.0.40; 1,941 tests passing; restart scenarios passed).
- Copilot's review of the pull request flagged two docs that now say the opposite of the code: `README.md` line 7 still says nothing can leave the app, and `docs/architecture.md` line 17 still says design reviews, change requests, UAT and the knowledge base are in memory. Both must describe services as disconnected until configured, and the records as stored in MongoDB.
- ADR-0010 records the decision. `docs/integrations.md` says, per service, what it does in AgencyOS, the variables to set, the scopes or permissions the credential needs, the webhook URL and events to subscribe, and how to test the connection.

- [ ] The guard test fails when a stand-in is wired back into a factory (prove it once, then revert)
- [ ] `.env.example` lists every variable in the registry, commented out, with no values
- [ ] `npm run build` passes
