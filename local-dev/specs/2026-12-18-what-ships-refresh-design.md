# What ships: say which outside services are on

Date: December 18, 2026. Status: approved by the owner on December 18, 2026, and built: the What ships table and the docs that link to it in `95aaa8a`, the ten-minute check in `2ede013`.

## The problem

Since December 17 the beta has three outside services connected on purpose: email (Resend), Deposits (Stripe, in test mode) and an AI model. The docs still describe a beta with every outside service off. `docs/ship-checklist.md` says both things on two lines next to each other ("Every outside service is off", then "Connected on the beta since: Resend, Stripe … and OpenAI").

Most of the stale text is only wrong. One part is a hazard. Step 8 of the ten-minute check tells the operator to approve the pipeline's client email and expect a refusal that names `RESEND_API_KEY`. With Resend live, following it sends a real email to the test Client's contact address.

## What the owner decided

1. **Scope:** the ship checklist and every other current doc. Dated records stay as they are: `docs/release-v1.md`, `docs/v1-release-readiness.md`, the dated history rows in `docs/plan.md`, verification reports, and ticket comments.
2. **One source of truth:** a table in "What ships" in `docs/ship-checklist.md`, one row per outside service. Every other doc links to that table instead of restating whether a service is on.
3. **The ten-minute check's email step:** the check's test Client gets a contact email address the owner controls. Approving the waiting email sends it for real, and the owner confirms it arrived and that the gate shows it as sent.
4. **The AI model:** Production sends agent model calls through Vercel AI Gateway (`LLM_PROVIDER=gateway`). The owner confirmed this on December 18.

## The table

The table has these columns: Service, On the beta, How it is reached, Since, What it does on the beta, and Last confirmed (date and by whom). The last column matters because the table records Vercel settings the repository cannot see.

First content, with the facts planning must confirm marked:

| Service | On the beta | How it is reached | Since | What it does on the beta |
| --- | --- | --- | --- | --- |
| Email (Resend) | On | `RESEND_API_KEY`, `AGENCYOS_EMAIL_FROM` | December 17 | An approved client email is sent. Nothing is sent without an operator's approval. |
| Deposits (Stripe) | On, test mode | A test-mode `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | December 17 | An approved Deposit creates a test-mode Checkout link. No real money moves. |
| AI model | On | Vercel AI Gateway (`LLM_PROVIDER=gateway`) | December 17 (gateway: to confirm) | Agent chat, agent memory, and the job kickoff if it is switched on. |
| OpenAI, direct | To confirm | `OPENAI_API_KEY` | To confirm | The knowledge base's embeddings. Synthetic agent runs and draft suggestions, if they still use their own OpenAI provider: to confirm. |
| Job kickoff (Vercel Workflow) | To confirm (off unless `AGENCYOS_JOB_KICKOFF_ENABLED=true`) | | | Starts a Job from a Project page. |
| Slack, GitHub, Linear, Monday.com, Figma, Exa | Off | | | A request that needs one is refused and names the missing variables. |

## Changes, doc by doc

`docs/ship-checklist.md`:
- **What ships:** the table replaces the "Every outside service is off" bullet and the "Connected on the beta since" bullet. One sentence follows it: every other service is off, and a request that needs one is refused and names the missing variables. The "Not included" bullet stays, because there are still no live payments and no automatic outbound messages.
- **Where it stands:** the "Outside services" row keeps its no-key evidence, which is a test result, and adds that three services are now connected on purpose, linking to the table. The "Approval queue" row's evidence came from a run with email off: keep it, dated.
- **Step 7 (Production variables):** keep it as the first setup, as done. Add that services were then connected one at a time, linking to the table.
- **Ten-minute check:**
  - The step that creates the Client uses a contact email the owner controls.
  - Step 8 approves the email, and the email arrives in that inbox.
  - The gate shows it as sent, and the audit log shows `policyGates.approve`.
  - Check "Before each later release" for anything that points at the old step.
- **Decisions waiting on the owner:** "Client email in the beta" was decided on December 17. Remove it from the open decisions and keep one dated line saying it was decided.
- **Known limits:** Stripe is in test mode, so no Deposit takes real money.
- **Later work:**
  - Ticket 08 (a Deposit Stripe credits leaves no audit entry) is no longer "before Stripe": Stripe is on.
  - Ticket 16 (a time limit on model replies) now applies: the AI model is on.

Other docs:
- **`docs/real-integrations-status.md`:** the line saying the beta "ships with every one of these services switched off" links to the table instead.
- **`docs/integrations.md`:**
  - The intro links to the table.
  - The AI section says the beta reaches the model through the gateway.
  - The agent-chat paragraph's readiness check now depends on the provider: with the gateway, `isGatewayReachable`; with OpenAI direct, `OPENAI_API_KEY`.
- **`docs/data-safety.md`, "Every variable the app reads":** the Resend, Stripe and OpenAI rows say they are set on the beta, linking to the table. Add `LLM_PROVIDER` and `AI_GATEWAY_API_KEY` if they are missing.
- **The rest:** sweep `README.md`, `docs/runbooks.md`, `docs/private-beta-auth.md`, `docs/plan.md` (current-state lines only), `docs/index` (the Mintlify home page) and `CONTEXT.md` for any other statement that the beta has no outside service.

## Facts planning must confirm in the code

- Which model calls go through `getModel` (`src/lib/llm/model.ts`), and so through the gateway. Which still need `OPENAI_API_KEY`: the knowledge base's embeddings (`src/lib/rag/get-knowledge-base.ts`), and the model the synthetic agent runs and draft suggestions are given (`docs/openai-bounded-provider.md`).
- What a chat answers with the gateway when it cannot sign in (`src/lib/agents/project-manager-chat-api.ts`, around line 132), so the docs say it exactly.
- Every phrase the sweep must catch: "every outside service is off", "switched off", "no AI model", "Resend is not connected", "while email is not connected", and "leave every outside service's variables unset".

## Out of scope

- No code change.
- No change to any setting in Vercel.
- Dated records.
- The open tickets themselves (08 and 16 are only re-labelled).

## How it is checked

- The phrase sweep finds none of the stale statements outside dated records.
- A link check of every changed doc passes, with relative links, `#fragments` and GitHub's anchor rules. The Mintlify docs (`docs/docs.json`, pull request #71) build from these pages.
- The ten-minute check reads correctly from end to end against today's page text. Every button and message it names exists in the app, for example in the smoke test's page states.
- The owner reviews the table's rows marked "to confirm".
