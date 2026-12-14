# 20 — Fixes from the pull request's automated reviews

**What to build:** Fix the findings Codex and Copilot left on pull request 38 after verifying each one against the code. A finding that turns out wrong is not changed; say why in the report.

**Blocked by:** 18 (commits first)

**Status:** done (pull request #39, merged December 12)

**Owns:** `src/lib/monday-sync/monday-webhook-api.ts`, `apply-monday-webhook.ts` and their tests; `src/app/(portal)/portal/projects/[projectId]/portal-deposits.tsx` and its test; `src/app/dashboard/projects/[projectId]/deposit-display.ts`, `deposit-requests.tsx` and their tests; `src/lib/stripe/` (http client, client port, fake, deposit request schemas, model, repositories, contract tests); `src/lib/policy-gates/effects.ts` and its test (only to store the new Deposit request field); `src/lib/github/` (client port, http client, fake, `open-pr-from-task.ts`) and their tests; in `docs/webhook-safety.md` and `docs/integrations.md`, only the lines that describe behaviour this ticket changes (package 18 wrote those docs and is committed first).

1. **Monday.com read failure loses the change** (Codex, `monday-webhook-api.ts` ~204). When reading the item back fails, the event is finished and answered 200, so Monday's retries are discarded as duplicates. A retryable failure (5xx, 429, transport) must release the ledger claim and answer 503 so Monday redelivers (it retries once a minute for 30 minutes), without writing a sync log or posting to Slack each time. A non-retryable failure (for example a revoked token) keeps today's behaviour: one `error` sync log, event finished.
2. **The portal's "paid" return hides every Deposit's link** (Copilot, `portal-deposits.tsx` ~53). Put the Checkout Session id in the success URL using the template variable Stripe documents for `success_url` (check https://docs.stripe.com/payments/checkout/custom-success-page), and suppress only that session's link.
3. **The payment deadline has no time zone** (Copilot, `portal-deposits.tsx` ~58 and `deposit-requests.tsx` ~59). Show the zone explicitly.
4. **The deadline is computed from when AgencyOS stored the request, not from Stripe** (Copilot, `deposit-display.ts` ~30). Read `expires_at` from the Checkout Session response, store it on the Deposit request, and use it. Records stored before this change have no `expiresAt`: fall back to `createdAt` plus 24 hours, as today.
5. **Pull requests always target `main`** (Copilot, `open-pr-from-task.ts` ~69). Read the repository's default branch from GitHub (documented `default_branch` on Get a repository) and use it as both the starting point of the new branch and the pull request's base.
6. **Deposit amounts above the adapter's maximum pass the pre-claim check** (Copilot, `deposit-request-schemas.ts` ~12). Apply the Stripe adapter's own upper bound (999,999,999,999 cents) when the Deposit is requested and in the pre-claim check, so such a gate is refused with 400 before the claim. Reuse the adapter's constant rather than copying it.

- [ ] The docs say what the code now does: Monday.com's 503 on a retryable read failure in `docs/webhook-safety.md`, and in `docs/integrations.md` the Checkout return link, the Deposit deadline source and the GitHub default branch (and the token permission reading it needs), where those docs mention them
- [ ] Each finding has a test that fails without its fix
- [ ] Existing Deposit requests without `expiresAt` still display correctly
- [ ] Own tests with `MONGODB_TEST_URI` set, `npx tsc --noEmit` and `npx eslint` on the owned files pass
