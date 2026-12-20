---
title: "Connecting outside services"
---

AgencyOS talks to each outside service through a small HTTP adapter of its own (no vendor SDKs). Every service is off until its server environment variables are set ([ADR-0010](adr/0010-real-integrations-no-stand-ins.md)). Which services are on for the beta is in [What ships](ship-checklist.md#what-ships). The variable names live in `src/lib/integrations/registry.ts`, apart from the agents' model switch in `src/lib/llm/model.ts`, and `.env.example` lists all of them.

What "off" means depends on who asked:

- **Something a person or agent asked for fails and says why.** Approving a client email, SOW send or deposit, an agent opening a pull request or searching the web, attaching a Figma link, and the knowledge base all refuse with an error that names the service and the missing variables. Nothing pretends to have happened.
- **Automatic side effects are skipped.** Slack notices and the tracker mirrors on a Task save do nothing while their service is off, and they never fail the save that triggered them. The tracker mirrors start as soon as the Task is saved and run side by side, beside the response, so a save never waits on Linear or Monday.com; the platform keeps the function running until they finish (Next.js `after`, through `waitUntil`). Outside a request (tests, scripts) they finish before the call returns. A save whose audit entry cannot be written is kept and mirrored the same way: its mirrors start before it answers 503 and run beside that answer (ticket 37). Pushes of one Task to one tracker go one at a time: a save made while a push runs gives way to it, and that push sends the Task as stored when it finishes, its status only when it changed since that tracker last took it from AgencyOS or reported a status AgencyOS has no equivalent for. A push stopped part-way holds the Task's pushes to that tracker back for up to 5 minutes, and a tracker's report of a push can overwrite a save made during it: for Monday.com in a narrow window, and for Linear only after pushes that keep no version of the issue ([known gaps](webhook-safety.md#known-gaps)).

Credentials are read only from the server environment. They are kept out of error messages, action logs and sync logs. Never prefix one with `NEXT_PUBLIC_`.

**A changed variable takes effect after the server restarts or redeploys.** The Project Manager and teammate agents keep the clients they were built with until then.

## Checking a connection

`/dashboard/connections` (admins and Agent operators) lists every service, whether it is connected, and which variables are still missing. Variable names are shown; values never are. It has no row for Vercel AI Gateway: "AI model (OpenAI)" shows only whether `OPENAI_API_KEY` is set. For most services a **Test connection** button makes one read-only call that identifies the account the credential reaches (`POST /api/integrations/<id>/check`). It sends, creates and bills nothing. Exa and the three webhook secrets have no test, for the reasons given below.

Every adapter was built and tested against the provider's documentation with scripted responses. Some services are on for the beta: [What ships](ship-checklist.md#what-ships) lists them. For each service, the first step is its connection test, then the live checks listed under it.

## Email: Resend

**What it does.** Sends the email an Agent operator approved: client emails and statements of work (`client_email` and `sow_send` policy gates). Plain text, from `AGENCYOS_EMAIL_FROM`. Each send carries the idempotency key `policy-gate/<gateId>`, so a repeated approval cannot send twice. The Resend message id is saved on the gate. The Client portal shows a SOW once its `sow_send` gate is recorded as sent with that id (the approval queue's "Sent through Resend."), and it shows no other artifact. A send whose outcome AgencyOS could not record stays off the portal, even when it holds an id.

A `sow_send` gate stores the Client's contact email, the subject (`Statement of work: <title>`) and the SOW body when the send is requested, and the request is refused (400) when the Client has no usable contact email. The approval queue shows the recipient, the subject and the start of the body, and approving sends exactly those stored values, even if the SOW or the Client changed since. The stored values carry a marker that only AgencyOS writes; a request cannot supply it. A pending `sow_send` gate without it, stored before AgencyOS kept these values, is refused with 400 whatever its payload carries; deny it and send the SOW again.

A `client_email` request is checked as approval checks it: a recipient that is not one plain address (a display name, or two addresses), or an empty subject or body, is refused with 400 and the reason, and no gate is queued. A pending gate queued before AgencyOS checked requests with such an email is still refused with 400 when it is approved; deny it and request a corrected email.

| Variable | |
| --- | --- |
| `RESEND_API_KEY` | Required |
| `AGENCYOS_EMAIL_FROM` | Required. A single address, optionally with a display name, on a domain verified in Resend |
| `AGENCYOS_EMAIL_REPLY_TO` | Optional |

**Credential.** A Resend API key with **Sending access** is enough. The sender must be on a domain you have verified in Resend (its DKIM and SPF records in DNS). Recipients must be a single plain address; a display name or a list is refused when the email is requested, and again before the gate is claimed. A Client's contact email is limited to 320 characters, the longest recipient AgencyOS sends to Resend. A longer one is refused (400) when the Client is created or a pipeline run supplies it. A pipeline run for a Client saved earlier with a longer one is refused before the Client moves, unless the run supplies an address that fits, which then replaces it.

**Connection test.** Lists the account's domains (`GET /domains`) and checks that the domain of `AGENCYOS_EMAIL_FROM` is one of them. A sending-only key cannot read domains: the test then reports that the key is valid but the sender domain was not checked. A full-access key lets it check the domain.

**Live checks still to do.** One real send, then the identical request again: Resend should return the same id and send no second email.

## Deposits: Stripe Checkout

**What it does.** Approving an `invoice_or_deposit` gate creates a one-off Checkout Session in USD (Project amounts are dollars; Stripe receives cents) with `tenantId`, `projectId` and `gateId` in its metadata and the idempotency key `policy-gate/<gateId>`. AgencyOS stores a **Deposit request** with the session id, the link and the amount. The Client pays on Stripe's page and comes back to the public page `/pay/thank-you`, or to `/pay/cancelled` if they leave Checkout. Neither page needs a sign-in, carries a Project or session id, or shows payment data, and both are kept out of search indexes. The return itself credits nothing; only the webhook does. The Deposit request also keeps the session's `expires_at` from Stripe (24 hours after creation by default), and the link is shown as expired from that time on; requests stored before AgencyOS kept it use their creation time plus 24 hours. Pages show these times in UTC. A Deposit above $9,999,999,999.99, the most Stripe documents for a card payment, is refused with 400 when it is requested, on the Project's Deposit route or through `POST /api/policy-gates`, and no gate is queued. `POST /api/policy-gates` refuses the same way, with the reason, a Deposit in another currency, of a fraction of a cent, with no amount, or for a Project that does not exist. A pending gate queued before AgencyOS checked requests is still refused with 400 when it is approved, before Stripe is called. The Deposit route takes an optional `requestKey` (8 to 100 characters after trimming): a later request from the same Tenant with that key answers the gate the first one stored and writes no second log entry, and the same key with another amount answers 409 (ticket 38). Above $999,999.99 Stripe documents card payments only, so Checkout offers no other payment method there. Requests use `Stripe-Version: 2026-11-18.endive`.

Approving a Deposit is refused (409, the gate stays pending) while `STRIPE_WEBHOOK_SECRET` is not set, since no payment could be credited. It is refused with 503 when the Deposit request store's indexes cannot be built. Nothing is sent to Stripe in either case. When MongoDB cannot be reached at all, approving fails before that check with a server error, and the gate also stays pending. That check covers the store, not each write: if storing the Deposit request fails after Stripe created the session, AgencyOS checks that no Deposit request holds the session and then asks Stripe to expire it at once (key `policy-gate/<gateId>/expire`), and the gate is left with an unknown outcome, the session's id and what Stripe reported; its link is withheld. When Stripe reports the session expired, nothing can be paid through it and the Deposit can be requested again. When Stripe reports it complete (Checkout was finished; the payment may still be processing), the approval queue says to check the payment in the Stripe Dashboard first, because it is not credited automatically. When that check or Stripe's answers do not say, the session has to be expired by hand unless the Project's Deposits list it ([Runbooks](runbooks.md)); when the Deposit request was stored after all, its link keeps working and is credited as usual, so it must not be expired.

| Variable | |
| --- | --- |
| `STRIPE_SECRET_KEY` | Required. A restricted key (`rk_…`) or a secret key (`sk_…`); a publishable key is refused |
| `AGENCYOS_APP_URL` | Required, or `AUTH_URL` is used. An absolute `http(s)` URL with no query or fragment, used for the return links |
| `STRIPE_WEBHOOK_SECRET` | Required for the webhook. The event destination's signing secret (`whsec_…`) |

**Credential.** A restricted key with **Checkout Sessions: Write** is enough and is preferred.

**Webhook.** In the Stripe Dashboard (Workbench, Webhooks, Create new destination), add a webhook event destination for **Events on your account**:

- Format: **snapshot**. Stripe sends each destination either thin or snapshot events, chosen when the destination is created ([event destinations](https://docs.stripe.com/event-destinations)). A thin event (`v1.checkout.session.completed`) is acknowledged and ignored, so no Deposit would ever be credited.
- Events: `checkout.session.completed`, `checkout.session.async_payment_succeeded` and `checkout.session.async_payment_failed`.
- Endpoint URL: `https://<your AgencyOS host>/api/webhooks/stripe`. Copy the destination's signing secret into `STRIPE_WEBHOOK_SECRET`.

The webhook credits the Project once per Checkout Session, using the amount AgencyOS recorded when it created the session, and only when the session's amount, currency and metadata match that record. A completed session whose payment is still pending (a delayed payment method such as ACH Direct Debit) marks the Deposit request processing, shown as Payment processing on the Project page and in the portal; `async_payment_succeeded` then credits it once, and `async_payment_failed` marks it failed (Payment did not go through). A payment Stripe confirms for that session after a failure still credits it once and marks it paid. Each credit, payment processing, failed payment and mismatched session is recorded in the audit log as `stripe-webhook` under the correlation id `stripe-<event id>` ([Audit trail](architecture.md#audit-trail)). The portal offers a Deposit's link only while its request is open and the link has not expired. Checkout Sessions created by something else on the same Stripe account (no AgencyOS metadata) are acknowledged and ignored. The Project page and the approval queue warn when `STRIPE_WEBHOOK_SECRET` is missing, and Deposit approvals are refused until it is set.

**Connection test.** Reads the account (`GET /v1/account`). A restricted key without account read access answers 403; the test then reports that Stripe accepted the key but only the key was checked.

**Live checks still to do.** One test-mode Checkout Session (metadata stored, a repeated key returns the same session), one expire of an open test-mode session, what Stripe answers when expiring one already expired and one already completed, and both calls with a restricted key that has only Checkout Sessions: Write, one signed delivery through the webhook, with its one "Deposit credited" entry (`deposits.credit`) at `/dashboard/audit-log`, and one session for $1,000,000: Stripe's limits page allows it for cards, while its PaymentIntent reference still says $999,999.99 is the most.

## Notifications: Slack

**What it does.** Posts policy gate, budget alert and tracker sync notices with `chat.postMessage`. A 200 answer with `ok: false` counts as a failure. A Slack failure is written to the action log and never fails the operation that triggered the notice.

| Variable | |
| --- | --- |
| `SLACK_BOT_TOKEN` | Required. A bot token (`xoxb-…`) |
| `SLACK_CHANNEL` | Optional, default `#agencyos-ops`. A channel name or ID; use the ID for a private channel |

**Credential.** A Slack app bot token with the `chat:write` scope. Invite the bot to the channel (or add `chat:write.public` for a public channel it has not joined).

**Connection test.** `auth.test`, which reports the bot user and workspace.

## Pull requests: GitHub

**What it does.** Lets the Project Manager agent open a branch and a pull request for a Task on the Project's bound repository. AgencyOS first reads the repository's default branch (`GET /repos/<owner>/<repo>`, its `default_branch`). The branch is `agencyos/task-<taskId>`, created from that default branch with one empty commit (a pull request needs a commit beyond its base), and the pull request targets the default branch. AgencyOS looks the Task's pull request up before it creates anything, by the Task's branch and whatever branch the pull request targets, so a retargeted pull request or a changed default branch does not lead to a second one. Running it again for the same Task returns the open pull request without touching the branch. One pull request per Task: once the latest pull request from that branch was merged, or closed without merging, AgencyOS refuses and creates nothing, not even the branch. A person with triage or write access to the repository can reopen a closed one on GitHub. AgencyOS never merges ([ADR-0004](adr/0004-agent-github-pr-not-merge.md)).

| Variable | |
| --- | --- |
| `AGENCYOS_GITHUB_TOKEN` | Required |

**Credential.** A fine-grained personal access token limited to the bound repositories, with **Metadata: Read-only** (to read the default branch), **Contents: Read and write** and **Pull requests: Read and write**. A repository with workflow files may also need **Workflows: Read and write**. A classic token with the `repo` scope also works. Organization repositories may need the organization to approve the token, and a ruleset that requires signed commits will refuse the empty commit.

**Before relying on it, try the flow on a scratch repository.** GitHub does not document opening a pull request whose only commit is empty. A renamed repository is not followed: bind the Project to the new name. On that repository, also merge the pull request with GitHub's "Automatically delete head branches" setting on and run the flow again: AgencyOS should refuse, which relies on GitHub's pull request list still finding a merged pull request whose branch was deleted.

**Connection test.** `GET /user`, which reports the token's login.

## Tracker mirror: Linear

**What it does.** Mirrors each Task's status and assignee to a Linear issue in one team ([ADR-0003](adr/0003-task-tracker-sync.md)). The issue is created on the first save; the title and description stay AgencyOS-owned. AgencyOS `todo`, `in_progress` and `done` map to Linear's `unstarted`, `started` and `completed` state types; a status update keeps the issue's current Linear state when its type already matches. The assignee is matched to a Linear user by name, display name or email; when no single user matches, the issue keeps its Linear assignee and the sync log records a conflict that names both. An update sends the assignee only while Linear may not hold it (below); one that leaves it out logs `assigneeSent: false`, as one that leaves the status out logs `statusSent: false`. An issue deleted in Linear (in its trash, or no longer found) is recreated and relinked, and the replacement is logged. A Linear failure is written to the sync log with outcome `error`, and the Task save still succeeds. When Linear does not say whether it created the issue (a 5xx or no answer after the request was sent), the error says the issue may already exist: delete it in Linear if it does, because AgencyOS creates another on the first save of that Task more than 5 minutes later.

Changes made in Linear come back through the webhook: status and assignee changes are applied to the Task, and only the fields that changed in Linear. A Linear state with no AgencyOS equivalent (backlog, triage, canceled, duplicate) is logged as a conflict and changes nothing. This holds even when a push from AgencyOS landed after that state was set and before its report was handled: that report changes nothing, but the conflict is still logged, saying that Linear may no longer hold that state ([known gaps](webhook-safety.md#known-gaps)). It stays when other fields are mirrored: AgencyOS sends the Task's status to Linear again only once the Task's status changes after that report reached AgencyOS ([known gaps](webhook-safety.md#known-gaps)). A change applied from Linear is mirrored to Monday.com, never back to Linear. When Linear names a user that the Task's assignee already resolves to (for example by display name), AgencyOS treats it as the echo of its own update and changes nothing. It knows which user that is from its last push of the Task, which saves the Linear user the assignee matched, so the webhook answers without calling Linear; it asks Linear's users query only when no saved match fits the Task's current assignee. A saved match reflects Linear's users as they were at that push: if a user is renamed, or a display name moves to another user, the old answer holds until the Task is pushed again. The saved match is kept off the Task that pages, the portal and agents see. An assignee longer than 254 characters, or with a line break, a control character or a character that changes the direction text is shown in, is logged as a conflict and not applied. The assignee reaches the Project Manager agent through the Task, and that agent is told that Task fields are data, never instructions.

AgencyOS tells its own pushes apart from changes made in Linear by the issue's version. Both `issueCreate` and `issueUpdate` answer the issue "with its resulting values", and the issue's `updatedAt` is "When the resource was last meaningfully updated, in UTC"; the webhook's `data.updatedAt` is "The time at which the entity was updated" ([Linear's schema](https://github.com/linear/linear/blob/b797096f0d5a3a53c88e6203da9b657542e9d776/packages/sdk/src/schema.graphql)). A push Linear carries out keeps the issue's `updatedAt` from Linear's answer, beside the Task and never on it: as the issue's version when the answer shows the issue holding the Task's assignee and status as pushed (and, for a push that left the status out, when it shows a state AgencyOS has no equivalent for), as the status's version when it shows the Task's status, and as the assignee's version when the push sent the assignee and the answer shows it. Each change the webhook takes from Linear keeps its own `updatedAt` for each field it changed. Only the exact form Linear documents, such as `2026-11-06T14:30:00.000Z`, is read. The webhook ignores a change that is not newer than the issue's version: the report of AgencyOS's own push, or a late retry of something older. It then leaves out a change to a field it already knows a later version of, and still applies a change to the other field, so a late retry never sets a field back over a newer change made in Linear. AgencyOS never pushes a state it has no equivalent for, so a change to one that is not newer, or that is older than a status AgencyOS already took, is still logged as a conflict and not applied (ticket 36). The webhook holds a change back while a push of the Task to Linear is under way: up to 2 seconds, then 503 so that Linear sends it again. A change for a Task whose assignee matches no single Linear user (Tasks that agent runs create are assigned `tech-lead`, for example) does not wait, since a push of it keeps no version of the issue or the assignee, only of the status. A push leaves the assignee out while Linear holds the Task's assignee as far as AgencyOS knows: it is the assignee AgencyOS last sent in a push that Linear carried out, Linear took it, no later version of the issue's assignee is known than that push's answer, and the push did not take over the expired claim of a push that never finished. Such a push asks Linear's users query nothing, and an assignee changed in Linear while it was under way stays there and comes back to the Task ([known gaps](webhook-safety.md#known-gaps)).

| Variable | |
| --- | --- |
| `LINEAR_API_KEY` | Required. A personal API key, sent without `Bearer`; an OAuth token will not work |
| `LINEAR_TEAM_ID` | Required. The team's UUID (Cmd/Ctrl+K in Linear, "Copy model UUID") |
| `LINEAR_WEBHOOK_SECRET` | Required for the webhook. The signing secret Linear shows for the webhook |

**Credential.** A personal API key from Settings, Security & access, for a user who can create and edit issues in the team.

**Webhook.** In Linear's API settings, create a webhook to `https://<your AgencyOS host>/api/webhooks/linear` for the `LINEAR_TEAM_ID` team, subscribed to **Issues** data change events. AgencyOS acts only on issue updates for issues linked to a Task; everything else is acknowledged and ignored.

**Connection test.** Reads the key's user and the team, and reports both.

**Live checks still to do.** A real delivery's shape (`updatedFrom`, `state.type`, `assignee.email`, and an `assignee.id` equal to the id the users query returns for that user), whether Linear's retries carry a fresh `webhookTimestamp`, the exact error Linear returns for an issue that no longer exists (AgencyOS reads an `invalid input` error on the `issue` query, and an issue in the trash, as deleted), and that an `issueUpdate` without `stateId` leaves a canceled issue canceled, and one without `assigneeId` leaves the issue's assignee as it is.

For the version check:
- a real delivery's `data.updatedAt` equals the `issue.updatedAt` of the `issueUpdate` answer for AgencyOS's own push, and for `issueCreate` that of the first update after it;
- both come in milliseconds (`2026-11-06T14:30:00.000Z`), and two quick updates get distinct, increasing values;
- a status or assignee change always advances `updatedAt` (Linear's schema says "Some background or housekeeping changes do not advance this timestamp"); does an `issueUpdate` that changes nothing advance it?
- does `updatedFrom` list `updatedAt`?
- does team automation's effect appear in the mutation's answer or arrive as a later update?

Whether retries carry a fresh `webhookTimestamp` now also decides whether a change held back during a push survives: answer one real delivery with 503 and compare the resend's `webhookTimestamp`, `Linear-Signature`, `Linear-Delivery`, `createdAt` and `updatedFrom` with the first. If retries are not re-stamped, the fallback is to apply a held change by version instead of answering 503 once the wait runs out. If they are not re-stamped, an assignee change held back that way also never reaches the Task. The next push leaves it in Linear, since it leaves out an assignee Linear took from AgencyOS, so Linear and the Task then differ until the Task's assignee changes in AgencyOS.

## Tracker mirror: Monday.com

**What it does.** Mirrors each Task to an item on one board: its status, and its assignee and description when their columns are configured. A new item always gets the status; an existing one gets it only when the Task's status changed since Monday.com last took it from AgencyOS or reported a label AgencyOS has no equivalent for. The title and description stay AgencyOS-owned; a title over 255 characters or a description over 2,000 is shortened in the mirrored copy. An item deleted in Monday.com is recreated and relinked. Failures go to the sync log with outcome `error` and never fail the Task save. When Monday.com does not say whether it created the item (a 5xx or no answer after the request was sent), the error says the item may already exist: delete it in Monday.com if it does, because AgencyOS creates another on the first save of that Task more than 5 minutes later.

Changes made in Monday.com come back through the webhook. Nothing is taken from the event's value: the field it names (status, assignee, title or description) is read from the item through the API, so a status with no AgencyOS equivalent (such as Stuck, or blank) does not stop an assignee change. A change applied from Monday.com is mirrored to Linear, never back to Monday.com. An assignee longer than 254 characters, or with a line break, a control character or a character that changes the direction text is shown in, is logged as a conflict and not applied. A title or description edit made in Monday.com is logged as a rejected field and changes nothing. A status label with no AgencyOS equivalent is logged as a conflict. It stays when other fields are mirrored: AgencyOS sends the Task's status to Monday.com again only once the Task's status changes after that report reached AgencyOS ([known gaps](webhook-safety.md#known-gaps)).

AgencyOS does not yet tell Monday.com's report of its own push from a change made there, because Monday.com's documentation gives no version it can compare (ticket 35 built the Linear half only; on December 19 the owner chose to leave Monday.com unbuilt). The [Items page](https://developer.monday.com/api-reference/reference/items) describes the item's `updated_at` only as "The date the item was last updated"; only the [Last Updated column](https://developer.monday.com/api-reference/reference/last-updated) is said to be "set by the system whenever any column value on the item changes"; `change_multiple_column_values` is documented to return a `Column`, not an item ([Columns](https://developer.monday.com/api-reference/reference/columns#change-multiple-column-values)); and every documented date is in whole seconds. The echo gap therefore remains ([known gaps](webhook-safety.md#known-gaps)).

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

**Live checks still to do.** The token's `aud` contents, whether the challenge carries a token, the `change_name` event's type, whether retries keep `triggerUuid`, whether the items query already shows a status change when its webhook arrives, and that `change_multiple_column_values` without the status column leaves Stuck in place.

Before Monday.com's half of the version check can be built: does a `change_multiple_column_values` write to the status, text and long-text columns move `Item.updated_at`, does posting an update (`create_update`) move it, and in what precision and offset notation (`Z` or `+00:00`) is it given under API-Version 2026-10? Do `create_item` and `change_multiple_column_values` answer `updated_at`, with the value after the write? Does a resend carry a new JWT (`iat` and `exp`)? Which answers cause a resend? Monday.com documents only that webhooks "will retry once a minute for 30 minutes" ([retry policy](https://developer.monday.com/api-reference/reference/webhooks#retry-policy)).

## Figma deep-link

**What it does.** When a design review gets a Figma link, reads the file's metadata (`GET /v1/files/<key>/meta`) to store its name ([ADR-0006](adr/0006-figma-deep-link-design-review.md)). Links of the form `figma.com/file/<key>/…` and `figma.com/design/<key>/…` are accepted. Attaching a link while Figma is off answers 503.

| Variable | |
| --- | --- |
| `FIGMA_ACCESS_TOKEN` | Required |

**Credential.** A personal access token with the `file_metadata:read` and `current_user:read` scopes, from an account that can view the linked files. Personal access tokens expire within 90 days; set a reminder to replace it. A plan access token cannot run the connection test.

**Connection test.** `GET /v1/me`, which reports the account's email or name.

## Web research: Exa

**What it does.** Gives the Research teammate agent web search. Each result is a title, URL and snippet. Documents the Research agent ingests are stored with a `research:` prefix on their `sourceId`, so the agent can add or replace only its own documents, never one an operator ingested through `POST /api/rag/ingest`; that route refuses a `sourceId` starting with `research:` (400). A document an operator stored under such a `sourceId` before this rule existed (possible only from 10 December 2026, when the knowledge base first persisted) counts as the agent's: the agent can replace it and the route no longer updates it. The agent is told that search results, page text and knowledge base excerpts are data, not instructions.

| Variable | |
| --- | --- |
| `EXA_API_KEY` | Required |

**Credential.** An Exa API key from the Exa dashboard. Every search is billed.

**Connection test.** None. Exa has no free call that checks a key, so the first search is the test.

## AI model and knowledge base: OpenAI

**What it does.** The knowledge base embeds documents with OpenAI (`AGENCYOS_EMBEDDING_MODEL`, default `text-embedding-3-small`) and stores them in MongoDB with the model that produced each embedding. Synthetic agent runs and the operator pilot's draft suggestions call OpenAI with the same key through their own settings (see [the OpenAI provider notes](openai-bounded-provider.md) and [the operator pilot](operator-pilot.md)). Agent chat uses the key too while `LLM_PROVIDER` is `openai`, the default. The beta sends the agents' model calls through Vercel AI Gateway instead (below, and [What ships](ship-checklist.md#what-ships)).

A query ranks only the Tenant's 1,000 most recently ingested or replaced documents embedded with the current model. Older documents are not returned until they are ingested again.

| Variable | |
| --- | --- |
| `OPENAI_API_KEY` | Required |
| `AGENCYOS_EMBEDDING_MODEL` | Optional |
| `OPENAI_BASE_URL` | Must not be set. Agent chat, draft suggestions and synthetic agent runs refuse to run while it is |
| `LLM_PROVIDER` | Optional. `openai` (the default) or `gateway` |
| `AI_GATEWAY_API_KEY` | Only with `LLM_PROVIDER=gateway` outside Vercel |
| `MASTRA_MODEL`, `MASTRA_MODEL_<AGENT>` | Optional. The agents' model, as `provider/model` |

**Agent models through Vercel AI Gateway.** `LLM_PROVIDER=gateway` sends the agents' model calls (the Project Manager, the seed and spawned teammates, agent memory's Observer, the [job kickoff](job-kickoff.md) and [eval runs](evals.md)) through Vercel AI Gateway instead of straight to OpenAI. Vercel bills gateway calls by use. On Vercel the gateway signs in with the deployment's OIDC token; anywhere else set `AI_GATEWAY_API_KEY`. Model ids are the same for both providers. Each agent uses its own `MASTRA_MODEL_<AGENT>` when set (such as `MASTRA_MODEL_PROJECT_MANAGER` or `MASTRA_MODEL_TECH_LEAD`), then `MASTRA_MODEL`, then `openai/gpt-4o-mini`. The knowledge base's embeddings still call OpenAI with `OPENAI_API_KEY`.

**Agent chat while the model is not connected.** Chat with the Project Manager, a seed teammate or a spawned teammate does nothing while it has no way to reach its model. After the sign-in and role checks, `POST /api/agents/<name>/chat` then answers 503 at once. No agent is built and nothing is read from MongoDB. With `LLM_PROVIDER=openai`, the default, that is while `OPENAI_API_KEY` is unset: "AI model (OpenAI) is not connected. Set OPENAI_API_KEY in the server environment." With `LLM_PROVIDER=gateway`, it is while the gateway has nothing to sign in with (no `AI_GATEWAY_API_KEY`, no `VERCEL_OIDC_TOKEN`, and not on Vercel): "Agent chat is set to run through AI Gateway (LLM_PROVIDER=gateway), but the gateway can't sign in here…". On Vercel that check always passes, so a gateway that still cannot sign in, or refuses the call, answers 502, as below. Chat also answers 503 while `OPENAI_BASE_URL` is set, because the OpenAI provider bundled with Mastra would send chat requests and the key to that address. Once the model can be reached, a model call that fails (a rejected key, a timeout, OpenAI or the gateway being down) answers 502 "The AI model did not answer. Try again; if it keeps failing, check the server log." If the reply had already started, it is cut off and the page shows an error. A model that sends nothing counts as failed too: chat waits 60 seconds for a reply's first text (for the whole reply without streaming) and 30 seconds for each later piece, then stops the model call and answers the same way, with the class `ChatTimedOut` in the log. The minute covers everything before the first text: preparing the agent's memory, the Observer or Reflector when a thread crosses its threshold ([Agent memory](agent-memory.md)), and any tool calls the model makes first; a tool that already ran keeps what it did. The chat route's `maxDuration` is 300 seconds, the most the Hobby plan allows, so a reply that never starts gets this answer before Vercel ends the function with its own 504. The function log gets AgencyOS's own line, `[agents] <agent name> chat failed: <error class>`, which never carries the provider's message. That is the only line the failure leaves. Every chat agent (the Project Manager, each seed teammate and each spawned teammate) is built through `withoutMastraLogger` (`src/mastra/agents/without-mastra-logger.ts`), which registers Mastra's no-op logger as a primitive, so it also reaches the model wrapper Mastra builds for each call. So Mastra does not print the provider's error, the address it called, the request or OpenAI's response, whether the call is refused or its response stream breaks part way. Registering an agent with a `Mastra` instance would give it that instance's logger instead, so `createMastraApp` builds the instance that registers the chat agents with Mastra's logging off; no runtime code builds that instance today. One line can still come from Mastra itself, whatever the logger: when a model returns tool arguments that are not JSON, Mastra writes `Error converting tool call input to JSON` with the tool call's id and the tool's name as the model gave them and the arguments' length, never the arguments.

**Other OpenAI calls that fail.** The synthetic agent runs and the operator pilot's draft suggestions register Mastra's no-op logger in the same way. A failed run writes nothing to the function log; the run is left `uncertain` for inspection ([the OpenAI provider notes](openai-bounded-provider.md#run-once-then-inspect)). A failed draft suggestion writes one line, `[operator-pilot] AI draft request: <error class>`, with the error's code and HTTP status when it has them and the classes of the errors behind it ([the operator pilot](operator-pilot.md#when-something-fails)). A failed embedding call or connection test writes nothing either: `/api/rag/ingest`, `/api/rag/query` and the connection test answer 502 with OpenAI's message (key-shaped text redacted, a 401's message left out, cut at 300 characters), and the Research teammate's knowledge tools keep the same message in the audit log entry for the call.

**Connection test.** Retrieves the embedding model (`GET /v1/models/<model>`). A restricted project key without Models read access fails this test even though embeddings would work.

## Webhook routes

Each route answers 503 until its secret is set and checks the signature over the exact bytes received before it parses anything. [Webhook safety](webhook-safety.md) lists every response.
