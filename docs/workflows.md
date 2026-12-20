---
title: "Workflows"
---

## Lead → onboard (client pipeline)

1. Create or locate a Client with `contactEmail`.
2. Run `ClientPipelineService.run` with a lead score.
3. Score ≥ 70 → stages `prospect` → `qualify` → `onboard` and queue a policy-gated welcome email.
4. Score 40–69 → `nurture` + gated nurture email.
5. Score &lt; 40 → `disqualified`.
6. Operators approve/deny the gate in the policy-gate queue. Approving sends the email through Resend once (idempotency key `policy-gate/<gateId>`); without Resend connected the approval is refused and the gate stays pending. Slack is notified on transitions when it is connected.

## Brief → SOW → scaffold

1. On a Project, create a `brief` artifact.
2. Generate a `sow` artifact from agreed scope.
3. `sendSowToClient` opens a `sow_send` policy gate that stores the recipient, subject and body (no silent client email; refused when the Client has no usable contact email, and the Project page shows why).
4. Once an operator approves that gate and Resend accepts the email (the approval queue says "Sent through Resend."), the SOW also shows in the Client portal. The portal shows no other artifact: not the brief, not the MVP scaffold, and not a SOW whose send is pending, denied, failed, or has an outcome AgencyOS could not record.
5. After human approval (or in parallel for internal work), `buildMVPScaffold` records the MVP scaffold artifact.
6. Agent action logs carry a `correlationId` across the chain.

## One-step job kickoff

When `AGENCYOS_JOB_KICKOFF_ENABLED=true`, a Project page has a **Start a job** form. Describe the work and press **Start job**: the Tech Lead drafts the brief, the Project Manager drafts the SOW, and the Job waits on its card for **Approve SOW** or **Deny**. Approving lets the Project Manager create the Tasks. It sends nothing to the Client: sending the SOW is still the `sow_send` policy gate above. See [One-step job kickoff](job-kickoff.md).

## Design review (+ Figma)

1. Operator creates a design review with `assetUrl` and/or `figmaUrl`.
2. Figma URLs are resolved through the Figma API (`GET /v1/files/<key>/meta`) to store the file name. Failures are logged and return actionable errors; attaching while Figma is not connected answers 503.
3. Client portal lists reviews, opens asset/Figma links, annotates, approves or rejects.

## Delivery controls

- **Change Request** — impact fields; agency + client decision path, stored in MongoDB.
- **UAT** — checklist items + sign-off (no e-sign vendor), stored in MongoDB.
- **Deposit** — an operator starts one from the Deposits section of the Project page: entering an amount in dollars and choosing **Request deposit** opens an `invoice_or_deposit` policy gate, and nothing goes to Stripe until it is approved. The form sends a request key with each submit and keeps it until a Deposit is requested, so a submit retried after a failure answers the gate its first try stored instead of opening a second one (ticket 38). Approving an `invoice_or_deposit` gate creates a Stripe Checkout Session and stores a Deposit request with its link. The Client pays on Stripe; the verified Stripe webhook then credits `Project.depositTotal` once, with the amount AgencyOS recorded. Checkout returns the Client to the public `/pay/thank-you` or `/pay/cancelled` page, and that return credits nothing. A delayed payment shows as processing until Stripe settles it.

## Scenario tests

`npm run test:scenarios` runs lead → onboard and brief → SOW → scaffold, and a sample seed of Clients, a Project, Tasks and a brief, as tests on in-memory repositories. They write nothing to MongoDB and call no outside service. For a browser walk-through against a real, isolated MongoDB, use `npm run demo:workflow` ([local workflow demo](local-workflow-demo.md)).
