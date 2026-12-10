# Connecting outside services

AgencyOS talks to each outside service through a small HTTP adapter of its own (no vendor SDKs). Every service is off until its server environment variables are set ([ADR-0010](adr/0010-real-integrations-no-stand-ins.md)). The variable names live in one place, `src/lib/integrations/registry.ts`, and `.env.example` lists all of them.

What "off" means depends on who asked:

- **Something a person or agent asked for fails and says why.** Approving a client email, SOW send or deposit, an agent opening a pull request or searching the web, attaching a Figma link, and the knowledge base all refuse with an error that names the service and the missing variables. Nothing pretends to have happened.
- **Automatic side effects are skipped.** Slack notices and the tracker mirrors on a Task save do nothing while their service is off, and they never fail the save that triggered them.

Credentials are read only from the server environment. They are kept out of error messages, action logs and sync logs. Never prefix one with `NEXT_PUBLIC_`.

**A changed variable takes effect after the server restarts or redeploys.** The Project Manager and teammate agents keep the clients they were built with until then.

## Checking a connection

`/dashboard/connections` (admins and Agent operators) lists every service, whether it is connected, and which variables are still missing. Variable names are shown; values never are. For most services a **Test connection** button makes one read-only call that identifies the account the credential reaches (`POST /api/integrations/<id>/check`). It sends, creates and bills nothing. Exa and the three webhook secrets have no test, for the reasons given below.

None of these adapters has made a call to the real service yet (the operator pilot's AI draft suggestions, an older OpenAI path, made one live request on 2026-12-06). Every one was built and tested against the provider's documentation with scripted responses. The first step for each service is its connection test, then the live checks listed under it.

## Email: Resend

**What it does.** Sends the email an Agent operator approved: client emails and statements of work (`client_email` and `sow_send` policy gates). Plain text, from `AGENCYOS_EMAIL_FROM`. Each send carries the idempotency key `policy-gate/<gateId>`, so a repeated approval cannot send twice. The Resend message id is saved on the gate.

| Variable | |
| --- | --- |
| `RESEND_API_KEY` | Required |
| `AGENCYOS_EMAIL_FROM` | Required. A single address, optionally with a display name, on a domain verified in Resend |
| `AGENCYOS_EMAIL_REPLY_TO` | Optional |

**Credential.** A Resend API key with **Sending access** is enough. The sender must be on a domain you have verified in Resend (its DKIM and SPF records in DNS). Recipients must be a single plain address; a display name or a list is refused before the gate is claimed.

**Connection test.** Lists the account's domains (`GET /domains`) and checks that the domain of `AGENCYOS_EMAIL_FROM` is one of them. A sending-only key cannot read domains: the test then reports that the key is valid but the sender domain was not checked. A full-access key lets it check the domain.

**Live checks still to do.** One real send, then the identical request again: Resend should return the same id and send no second email.

## Deposits: Stripe Checkout

**What it does.** Approving an `invoice_or_deposit` gate creates a one-off Checkout Session in USD (Project amounts are dollars; Stripe receives cents) with `tenantId`, `projectId` and `gateId` in its metadata and the idempotency key `policy-gate/<gateId>`. AgencyOS stores a **Deposit request** with the session id, the link and the amount. The Client pays on Stripe's page and comes back to `/portal/projects/<projectId>?deposit=paid&session_id=<Checkout Session id>` (Stripe fills in its `{CHECKOUT_SESSION_ID}` template), or to `?deposit=cancelled`. The return itself credits nothing; only the webhook does, and the portal stops offering only that session's link. The Deposit request also keeps the session's `expires_at` from Stripe (24 hours after creation by default), and the link is shown as expired from that time on; requests stored before AgencyOS kept it use their creation time plus 24 hours. Pages show these times in UTC. A Deposit above $9,999,999,999.99, the most Stripe charges, is refused when it is requested, and again with 400 when its gate is approved, before Stripe is called. Requests use `Stripe-Version: 2026-11-18.endive`.

| Variable | |
| --- | --- |
| `STRIPE_SECRET_KEY` | Required. A restricted key (`rk_…`) or a secret key (`sk_…`); a publishable key is refused |
| `AGENCYOS_APP_URL` | Required, or `AUTH_URL` is used. An absolute `http(s)` URL with no query or fragment, used for the return links |
| `STRIPE_WEBHOOK_SECRET` | Required for the webhook. The event destination's signing secret (`whsec_…`) |

**Credential.** A restricted key with **Checkout Sessions: Write** is enough and is preferred.

**Webhook.** In the Stripe Dashboard (Workbench, Webhooks, Create new destination), add a webhook event destination for **Events on your account**:

- Format: **snapshot**. Stripe sends each destination either thin or snapshot events, chosen when the destination is created ([event destinations](https://docs.stripe.com/event-destinations)). A thin event (`v1.checkout.session.completed`) is acknowledged and ignored, so no Deposit would ever be credited.
- Events: `checkout.session.completed` and `checkout.session.async_payment_succeeded`.
- Endpoint URL: `https://<your AgencyOS host>/api/webhooks/stripe`. Copy the destination's signing secret into `STRIPE_WEBHOOK_SECRET`.

The webhook credits the Project once per Checkout Session, using the amount AgencyOS recorded when it created the session, and only when the session's amount, currency and metadata match that record. Checkout Sessions created by something else on the same Stripe account (no AgencyOS metadata) are acknowledged and ignored. The Project page warns when `STRIPE_WEBHOOK_SECRET` is missing, since payments would then not be recorded.

**Connection test.** Reads the account (`GET /v1/account`). A restricted key without account read access answers 403; the test then reports that Stripe accepted the key but only the key was checked.

**Live checks still to do.** One test-mode Checkout Session (metadata stored, a repeated key returns the same session) and one signed delivery through the webhook.

## Notifications: Slack

**What it does.** Posts policy gate, budget alert and tracker sync notices with `chat.postMessage`. A 200 answer with `ok: false` counts as a failure. A Slack failure is written to the action log and never fails the operation that triggered the notice.

| Variable | |
| --- | --- |
| `SLACK_BOT_TOKEN` | Required. A bot token (`xoxb-…`) |
| `SLACK_CHANNEL` | Optional, default `#agencyos-ops`. A channel name or ID; use the ID for a private channel |

**Credential.** A Slack app bot token with the `chat:write` scope. Invite the bot to the channel (or add `chat:write.public` for a public channel it has not joined).

**Connection test.** `auth.test`, which reports the bot user and workspace.

## Pull requests: GitHub

**What it does.** Lets the Project Manager agent open a branch and a pull request for a Task on the Project's bound repository. AgencyOS first reads the repository's default branch (`GET /repos/<owner>/<repo>`, its `default_branch`). The branch is `agencyos/task-<taskId>`, created from that default branch with one empty commit (a pull request needs a commit beyond its base), and the pull request targets the default branch. Running it again for the same Task reuses the branch and pull request. AgencyOS never merges ([ADR-0004](adr/0004-agent-github-pr-not-merge.md)).

| Variable | |
| --- | --- |
| `AGENCYOS_GITHUB_TOKEN` | Required |

**Credential.** A fine-grained personal access token limited to the bound repositories, with **Metadata: Read-only** (to read the default branch), **Contents: Read and write** and **Pull requests: Read and write**. A repository with workflow files may also need **Workflows: Read and write**. A classic token with the `repo` scope also works. Organization repositories may need the organization to approve the token, and a ruleset that requires signed commits will refuse the empty commit.

**Before relying on it, try the flow on a scratch repository.** GitHub does not document opening a pull request whose only commit is empty. A renamed repository is not followed: bind the Project to the new name.

**Connection test.** `GET /user`, which reports the token's login.

## Tracker mirror: Linear

**What it does.** Mirrors each Task's status and assignee to a Linear issue in one team ([ADR-0003](adr/0003-task-tracker-sync.md)). The issue is created on the first save; the title and description stay AgencyOS-owned. AgencyOS `todo`, `in_progress` and `done` map to Linear's `unstarted`, `started` and `completed` state types; a status update keeps the issue's current Linear state when its type already matches. The assignee is matched to a Linear user by name, display name or email; when no single user matches, the assignee is left as it is in Linear. A Linear failure is written to the sync log with outcome `error`, and the Task save still succeeds.

Changes made in Linear come back through the webhook: status and assignee changes are applied to the Task, and only the fields that changed in Linear. A Linear state with no AgencyOS equivalent (backlog, triage, canceled, duplicate) is logged as a conflict and changes nothing.

| Variable | |
| --- | --- |
| `LINEAR_API_KEY` | Required. A personal API key, sent without `Bearer`; an OAuth token will not work |
| `LINEAR_TEAM_ID` | Required. The team's UUID (Cmd/Ctrl+K in Linear, "Copy model UUID") |
| `LINEAR_WEBHOOK_SECRET` | Required for the webhook. The signing secret Linear shows for the webhook |

**Credential.** A personal API key from Settings, Security & access, for a user who can create and edit issues in the team.

**Webhook.** In Linear's API settings, create a webhook to `https://<your AgencyOS host>/api/webhooks/linear` for the `LINEAR_TEAM_ID` team, subscribed to **Issues** data change events. AgencyOS acts only on issue updates for issues linked to a Task; everything else is acknowledged and ignored.

**Connection test.** Reads the key's user and the team, and reports both.

**Live checks still to do.** A real delivery's shape (`updatedFrom`, `state.type`, `assignee.email`), and whether Linear's retries carry a fresh `webhookTimestamp`.

## Tracker mirror: Monday.com

**What it does.** Mirrors each Task to an item on one board: status always, assignee and description when their columns are configured. The title and description stay AgencyOS-owned; a title over 255 characters or a description over 2,000 is shortened in the mirrored copy. An item deleted in Monday.com is recreated and relinked. Failures go to the sync log with outcome `error` and never fail the Task save.

Changes made in Monday.com come back through the webhook. Only the status label is read from the event; the assignee is read again from the item through the API. A title or description edit made in Monday.com is logged as a rejected field and changes nothing. A status label with no AgencyOS equivalent is logged as a conflict.

| Variable | |
| --- | --- |
| `MONDAY_API_TOKEN` | Required. A personal API token |
| `MONDAY_BOARD_ID` | Required. The board's numeric id |
| `MONDAY_STATUS_COLUMN_ID` | Optional, default `status`. A Status column |
| `MONDAY_ASSIGNEE_COLUMN_ID` | Optional. A Text column; without it the assignee is not mirrored |
| `MONDAY_DESCRIPTION_COLUMN_ID` | Optional. A Long text column; without it the description is not mirrored |
| `MONDAY_STATUS_LABEL_TODO` | Optional, default `Not started` |
| `MONDAY_STATUS_LABEL_IN_PROGRESS` | Optional, default `Working on it` |
| `MONDAY_STATUS_LABEL_DONE` | Optional, default `Done` |
| `MONDAY_SIGNING_SECRET` | Required for the webhook. The Signing Secret of your monday app |

**Credential.** A personal API token (Developer Center, API token) of an active, non-viewer user with a confirmed email who can edit the board. The three status labels must already exist on the status column; a new board may not have "Not started".

**Webhook.** Only a webhook that a monday app creates is signed, and AgencyOS refuses unsigned events (401). A webhook added from the board's Integrations center is not signed and will not work. To create a signed one:

1. Create a monday app with an integration feature, and note its Signing Secret (`MONDAY_SIGNING_SECRET`).
2. Get an OAuth token for that app.
3. With that token, call the `create_webhook` mutation for `MONDAY_BOARD_ID` with the URL `https://<your AgencyOS host>/api/webhooks/monday` and the `change_column_value` event. Add a second one for `change_name` if you want title edits made in Monday.com to show in the sync log as rejected.

Monday.com sends a URL challenge when the webhook is created; the route answers it once `MONDAY_SIGNING_SECRET`, `MONDAY_API_TOKEN` and `MONDAY_BOARD_ID` are set. The signed token names the address it was sent to, so a reverse proxy in front of AgencyOS must pass the original `Host` header. Use a separate monday app, and so a separate Signing Secret, for each deployment. Monday.com's token covers the address and time but not the body.

**Connection test.** Reads the token's user and the board, and checks that each configured column exists and has the right type.

**Live checks still to do.** The token's `aud` contents, whether the challenge carries a token, the `change_name` event's type, and whether retries keep `triggerUuid`.

## Figma deep-link

**What it does.** When a design review gets a Figma link, reads the file's metadata (`GET /v1/files/<key>/meta`) to store its name ([ADR-0006](adr/0006-figma-deep-link-design-review.md)). Links of the form `figma.com/file/<key>/…` and `figma.com/design/<key>/…` are accepted. Attaching a link while Figma is off answers 503.

| Variable | |
| --- | --- |
| `FIGMA_ACCESS_TOKEN` | Required |

**Credential.** A personal access token with the `file_metadata:read` and `current_user:read` scopes, from an account that can view the linked files. Personal access tokens expire within 90 days; set a reminder to replace it. A plan access token cannot run the connection test.

**Connection test.** `GET /v1/me`, which reports the account's email or name.

## Web research: Exa

**What it does.** Gives the Research teammate agent web search. Each result is a title, URL and snippet.

| Variable | |
| --- | --- |
| `EXA_API_KEY` | Required |

**Credential.** An Exa API key from the Exa dashboard. Every search is billed.

**Connection test.** None. Exa has no free call that checks a key, so the first search is the test.

## AI model and knowledge base: OpenAI

**What it does.** The knowledge base embeds documents with OpenAI (`AGENCYOS_EMBEDDING_MODEL`, default `text-embedding-3-small`) and stores them in MongoDB with the model that produced each embedding. Agent chat and the operator pilot's draft suggestions use the same key through their own settings (see [the OpenAI provider notes](openai-bounded-provider.md) and [the operator pilot](operator-pilot.md)).

| Variable | |
| --- | --- |
| `OPENAI_API_KEY` | Required |
| `AGENCYOS_EMBEDDING_MODEL` | Optional |

**Connection test.** Retrieves the embedding model (`GET /v1/models/<model>`). A restricted project key without Models read access fails this test even though embeddings would work.

## Webhook routes

Each route answers 503 until its secret is set and checks the signature over the exact bytes received before it parses anything. [Webhook safety](webhook-safety.md) lists every response.
