# 19 — Approval queue and Deposit display

**What to build:** The approval queue says what really happened, and a Project shows its open Deposit request.

**Blocked by:** 13 — Policy gate effects

**Status:** done (pull request #38, merged December 10)

**Owns:** `src/app/dashboard/policy-gates/` (all files), and the Deposit display on the Project pages (`src/app/dashboard/projects/[projectId]/` and, if the Client should see it, `src/app/(portal)/portal/projects/[projectId]/`).

- For a pending gate, show whether its service is connected, and when it is not, which variables are missing (names only), so the Agent operator knows the approval will be refused.
- For a decided gate, show `succeeded` with the provider reference (Resend message id, Stripe Checkout Session id and link), `failed` with the reason, or `unknown` with what to check. Never "execution: succeeded" for something that did not happen.
- The request form and copy still describe a demo: the heading "Request demo client email gate", the line "Approve runs a demo effect (no Resend send)", the default recipient `client@example.com` and body "Demo gated client email." in `request-client-email-form.tsx` and `actions.ts`, and the success message "Gate approved; effect completed." Make them describe what now happens: approving sends the email through Resend, or is refused while Resend is not connected. No default recipient.
- The server action's messages match the API's new outcomes (refused before claim, sent, failed with nothing sent, unknown).
- The Project page shows an open Deposit request with its Checkout link and amount, and a credited Deposit once the Stripe webhook has recorded it.
- From the approval effects package (done; read `src/lib/policy-gates/` and `src/lib/stripe/deposit-request-*.ts`, do not change them):
  - Decision outcomes from `handleDecidePolicyGate`: 200 approved (`effectStatus` succeeded, `effectReference` holds `{ provider, id, url? }`); 409 not connected (gate stays pending; the message names the missing settings) or already decided; 400 invalid action (gate stays pending); 502 the provider refused after the claim (gate `failed`, `effectError` holds the reason; nothing left AgencyOS, the action can be requested again); 503 unknown outcome (reconcile). `decidePolicyGateAction` in `actions.ts` revalidates only on 503 and 409; also revalidate on 502.
  - Render `effectReference.url` as a link only when it is an https URL. Show `effectError` as text.
  - A gate left `running` (a crash between the provider call and the completion write) should read as possibly interrupted, with what to check.
  - Deposit requests: `createMongooseDepositRequestRepository().listByProject(tenantId, projectId)` returns `{ status: "open" | "paid", sessionId, url, amount, currency, ... }`.

- [ ] Every outcome the policy gate service can produce has a test for what the queue shows
- [ ] No credential value reaches the browser
- [ ] Both themes and keyboard navigation work
- [ ] Own tests, `npx tsc --noEmit` and `npx eslint` on the owned files pass
