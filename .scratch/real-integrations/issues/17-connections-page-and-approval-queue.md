# 17 — Connections page and approval queue

**What to build:** An Agent operator can see which services are connected and test each one, and the approval queue says what really happened.

**Blocked by:** 13 — Policy gate effects, and every adapter

**Status:** ready-for-agent

**Owns:** `src/app/dashboard/connections/`, `src/app/api/integrations/`, `src/lib/integrations/connection-checks.ts` and its test, `src/app/dashboard/policy-gates/`, the dashboard navigation, and the Deposit display on the Project pages.

- `/dashboard/connections` lists every service from the registry: what it is for, connected or not, and the variable names still missing. Never a value.
- A test button per connected service runs its `verify…Connection` through an operator-only API route and shows the account it reached or the reason it failed. It sends, creates and bills nothing.
- The approval queue shows, for a pending gate, whether its service is connected; for a decided gate, `succeeded` with the provider reference, `failed` with the reason, or `unknown`.
- The Project page shows an open Deposit request with its Checkout link.
- The approval queue's request form and copy still describe a demo: the heading "Request demo client email gate", the line "Approve runs a demo effect (no Resend send)", the default recipient `client@example.com` and body "Demo gated client email." in `request-client-email-form.tsx` and `actions.ts`, and the success message "Gate approved; effect completed." Make them describe what now happens: approving sends the email through Resend, or is refused while Resend is not connected. No default recipient.
- `src/lib/design-reviews/design-reviews-api.ts` answers 400 for every `FigmaAttachError`, including "Figma deep-link is not connected". Answer 503 when `findIntegrationError(error.cause)` is an `IntegrationNotConfiguredError`. This package owns that file and its test for this change.
- Connection tests that exist: `verifyResendConnection` (`src/lib/email/resend-http-client.ts`), `verifySlackConnection` (`src/lib/slack/slack-http-client.ts`), `verifyFigmaConnection` (`src/lib/figma/figma-http-client.ts`), `verifyOpenAiConnection` (`src/lib/rag/openai-embedding-client.ts`), and those the Stripe, GitHub, Linear and Monday packages add (grep for `export const verify`). Exa has no free identity call, and the three webhook secrets cannot be tested without an event: show those as connected or not, with no test button.

- [ ] An operator sees the page; a Client and an anonymous visitor do not
- [ ] No credential value reaches the browser (assert it in a test)
- [ ] Both themes and keyboard navigation work
- [ ] Own tests, `npx tsc --noEmit` and `npx eslint` on the owned files pass
