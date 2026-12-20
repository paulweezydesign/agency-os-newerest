---
title: "Runbooks"
---

## Local bootstrap

```bash
npm ci
cp .env.example .env.local   # set MONGODB_URI; outside services stay off until their variables are set
npm run test:scenarios       # pipeline, artifact and seed scenarios as tests (in-memory, no outside calls)
npm run build                # lint, typecheck, tests, production build
```

Seed users (Credentials): `admin@agencyos.local` / `admin-dev`, `operator@agencyos.local` / `operator-dev`, `client@agencyos.local` / `client-dev` (portal client id `SEED_CLIENT_ID`).

## External API resilience

Every outside service adapter goes through `integrationRequest` (`src/lib/integrations/http.ts`), which uses the shared `withRetry` helper (`src/lib/http/with-retry.ts`: timeout, exponential backoff, `Retry-After`). Reads retry automatically, and so do Exa searches and OpenAI embedding requests, which change nothing. A write retries only when it carries an idempotency key the provider honours (Resend and Stripe, key `policy-gate/<gateId>`; expiring a Checkout Session AgencyOS could not record uses `policy-gate/<gateId>/expire`). Once any attempt of a write may have reached the provider, a failure is reported as `unknown`, never as "not sent".

| Integration | When it is not connected | When the provider fails |
| --- | --- | --- |
| Resend, Stripe (approval effects) | Approval refused with 409 before the gate is claimed; it stays pending. A Deposit also needs `STRIPE_WEBHOOK_SECRET` | Refused by the provider: gate `failed` (502), nothing left AgencyOS; fix the cause and request the action again. Ambiguous: gate `unknown` (503); check the provider before acting |
| Slack | Notices skipped | Written to AgentActionLog as an error; never fails the triggering operation |
| Linear, Monday.com (Task mirror) | Mirror skipped | Written to the sync log with outcome `error`; the Task save still succeeds |
| GitHub, Exa, knowledge base (agent tools) | The tool call fails and names the missing variables | The tool call fails with the provider's scrubbed message |
| Figma (design review attach) | 503 | Logged to AgentActionLog; 400 with an actionable message |

`/dashboard/connections` shows which services are connected and runs a read-only connection test. A changed variable takes effect after a restart or redeploy. Setup for each service is in [Connecting outside services](integrations.md).

Circuit breaker: there is no global breaker; side-channels fail open and sync failures are logged.

## Webhooks

The Stripe, Linear and Monday.com webhook routes answer 503 until their signing secret is set, then verify the provider's signature over the raw body before parsing, and apply each event once through a ledger in MongoDB. [Webhook safety](webhook-safety.md) lists every response; [Connecting outside services](integrations.md) says how to subscribe each one.

## Correlation IDs

Pass `x-correlation-id` (or generate) through task/artifact/gate/Slack paths. The Client, Project, Task and client pipeline handlers read it in one place, `src/lib/agent-action-logs/correlation-id.ts`, and use a new UUID when it is missing. The dashboard's Client, Project, Task and artifact actions send a new one on every submit.

To follow one request, open `/dashboard/audit-log`, type its correlation id into the "Correlation id" field and press Show entries (or open `/dashboard/audit-log?correlationId=<id>`). You can also click the correlation id under any entry. The page lists every entry of that request in your tenant, newest first, 50 to a page; "Older entries" and "Newest entries" keep the filter, and "Show all entries" clears it. Each entry's heading is a plain-words name such as "Client created: Acme Co", "Spend recorded: Website", "GitHub repo bound: Website" or "Deposit credited: $1,250.50". The tool name this runbook uses (`clients.create`, `projects.recordSpend`, `policyGates.approve`, ...) is on the "Action" line under it; an action with no plain-words name uses its tool name as the heading. Under it are the time in UTC, who acted, whether it succeeded, the Client and Project it concerns, and, behind "Input and result", its input and result. The entry for a Deposit that Stripe's webhook credited, marked processing or failed, or refused as `mismatch` is under `stripe-<event id>`, with the event id from the Stripe Dashboard (the event destination's delivery log). Its input names the gate; `/dashboard/policy-gates?gateId=<gate id>` shows that gate and who approved it.

## Common failures

- **Figma attach 400** — the link is not a `figma.com/file/<key>` or `/design/<key>` URL, or Figma refused it (the token's account cannot view the file, or the token expired). **503** means `FIGMA_ACCESS_TOKEN` is not set.
- **Approval refused with 409** — the gate's provider is not connected, or a variable is set but unusable (for example a publishable Stripe key or a relative `AGENCYOS_APP_URL`); the message names the variable and the gate stays pending. A Deposit is also refused while `STRIPE_WEBHOOK_SECRET` is not set. Fix it, restart, and approve again. A 409 also means the gate was already decided.
- **Approval refused with 400** — the saved action is not valid (for example a recipient with a display name, or a non-USD deposit); the gate stays pending: deny it and request a corrected action. `POST /api/policy-gates` now refuses such an action with 400 and the same reason when it is requested, and opens no gate, so a gate refused this way was queued before AgencyOS checked requests. A SOW send requested before AgencyOS stored its recipient and content is refused this way: deny it and send the SOW again. A SOW send for a Client without a usable contact email is refused with 400 when it is requested, and no gate is opened.
- **Approval refused with 503, cannot store the Deposit request** — the Deposit request store's indexes could not be built (for example on the first Deposit approval after a deploy). Nothing reached Stripe and the gate stays pending; approve again once MongoDB is healthy. When MongoDB cannot be reached at all, approving fails with a server error instead, and the gate also stays pending.
- **Gate `failed` (502)** — the provider refused the call and nothing left AgencyOS. Fix the cause and request the action again. The reason "AgencyOS could not read the records this action needs." means MongoDB failed after the approval was recorded and before the provider was called: nothing was sent, and a `[policy-gates] gate <id>` line gives the error's class. Request the action again once MongoDB is healthy.
- **Gate `unknown` (503)** — AgencyOS cannot tell whether the provider acted. Check the Resend log or the Stripe Dashboard for the gate's idempotency key `policy-gate/<gateId>` before doing anything else. A Deposit gate whose queue entry says Checkout Session expired, or Checkout complete in Stripe, already holds Stripe's answer: see the Deposit entry below.
- **Portal 404** — ensure Client id matches `SEED_CLIENT_ID` for the seed client user.
- **Portal shows "No artifacts yet."** — the portal shows a SOW only once its `sow_send` gate was approved and Resend accepted the email (the approval queue says "Sent through Resend."). It never shows a brief, an MVP scaffold or a SOW that was not sent. A SOW send whose outcome is unknown stays off it too: see **Gate `unknown` (503)** before sending the SOW again.
- **Agent chat shows an error** — which provider the beta's chat uses is in [What ships](ship-checklist.md#what-ships). "AI model (OpenAI) is not connected…" means `LLM_PROVIDER` is `openai` (the default) and `OPENAI_API_KEY` is unset: set the key and redeploy. "Agent chat is set to run through AI Gateway (LLM_PROVIDER=gateway), but the gateway can't sign in here…" means the gateway has no credential: set `AI_GATEWAY_API_KEY`, or run on Vercel, where the deployment's OIDC token is used. "Custom OpenAI endpoints are not supported for agent chat…" means `OPENAI_BASE_URL` is set: remove it and redeploy. "The AI model did not answer…" means the model call failed: find `[agents] <agent name> chat failed: <error class>` in the function log. `AI_APICallError` means OpenAI refused or failed the call: check the key, its quota and OpenAI's status page. Through the gateway the class is the gateway's own, such as `GatewayAuthenticationError` (it could not sign in) or `GatewayRateLimitError`: check AI Gateway in the Vercel dashboard. `ChatTimedOut` means no text came for 60 seconds at the start of the reply, or for 30 seconds part-way, and AgencyOS stopped the call. The minute includes agent memory's Observer and Reflector on the message that crosses a thread's threshold, so `ChatTimedOut` on every message to one agent can mean the memory model (`AGENCYOS_AGENT_MEMORY_MODEL`) is slow or failing ([Agent memory](agent-memory.md)). Anything the agent's tools did before the stop stays done: check the Project's Tasks before trying again. Another timeout or abort class means the provider gave up first. A reply that stops part-way is the same failure after the text had started.
- **Deposit paid but not credited** — check the Stripe event destination's delivery log. 401 means `STRIPE_WEBHOOK_SECRET` does not match the destination; 503 means it is not set; an `ignored` thin event means the destination uses thin payloads instead of snapshot; `mismatch` or `unknown_session` means the session does not match a stored Deposit request. A `mismatch` is also in the audit log as "Deposit refused: Checkout Session does not match its request", by `stripe-webhook`, under correlation id `stripe-<event id>`.
- **Deposit shown as Payment processing** — a delayed payment Stripe has not settled yet; it is credited when `checkout.session.async_payment_succeeded` arrives. **Payment did not go through** means Stripe sent `checkout.session.async_payment_failed` and nothing was credited; if Stripe later confirms the payment for that session, the Deposit becomes paid and is credited once.
- **Stripe webhook answered 500** — the event was not applied, or it was applied but its audit entry could not be written or the event could not be marked finished. Nothing is undone either way. Stripe resends the event, three times over a few hours in test mode and for up to three days in live mode, and the resend applies it or writes the entry, a second time if the first was stored after all. If deliveries keep failing, find the error in the function log and check MongoDB; once that is fixed and Stripe has stopped retrying, resend the event from the Stripe Dashboard (possible for 15 days after the event).
- **Deposit gate with an unknown outcome, or possibly interrupted** — find its Checkout Session: the approval queue shows its id when AgencyOS recorded one; otherwise look in the Stripe Dashboard for a session whose metadata `gateId` is the gate's id. Then check whether that session is listed in the Project's Deposits. If it is not, a payment through it would not be credited: do not send its link, and while it is open expire it with `POST /v1/checkout/sessions/<id>/expire` before requesting the Deposit again. When the approval queue says Stripe reports the session expired, request the Deposit again. When it says Checkout is complete in Stripe, check that payment in the Stripe Dashboard first: it may still be processing, no Deposit request holds it, and it is not credited automatically.
- **Deposit request failed or its answer was lost** — submitting the Request deposit form again from the same page sends the same request key, so it answers the gate the first try stored instead of storing a second (ticket 38). After a reload, or through `POST /api/projects/<id>/deposits` without a `requestKey`, a new request is a new gate: look in the approval queue first, and deny a second gate for the same Deposit. A 409 saying an earlier try asked for a different amount means the earlier try's gate is stored: find it in the approval queue, then reload the page to request another.
- **Tracker issue or item created twice** — the sync log has an earlier error saying the issue or item may already exist: Linear or Monday.com did not answer whether it created the first one. Delete the one the Task is not linked to: the sync log entry that created the linked one carries its id.
- **Sync log: "This change is waiting on a push of this Task"** — a save gave way to a push of the same Task to that tracker that started more than 3 minutes earlier, usually because the platform stopped the function during the push. The first save of the Task after the time the entry names sends the Task to that tracker; if no save is coming, save the Task again after that time. If the entry keeps appearing, check the function's maximum duration: a push to Linear can take a little over two minutes while Linear is failing or rate-limiting.
- **Linear stopped delivering** — Linear may disable a webhook after repeated failed deliveries, and it counts an answer slower than 5 seconds as failed. Re-enable it in Linear's API settings.
- **Linear deliveries answered 503 "A push of this Task to Linear is under way"** — a change arrived while AgencyOS was pushing the same Task to Linear, and the push did not finish within 2 seconds (or took its claim after Linear's users query was asked). Linear sends it again after 1 minute, 1 hour and 6 hours, and the resend is applied or ignored by version. If they repeat for one Task for up to 5 minutes, a push of that Task stopped part-way and holds its claim until it expires; look in that Task's Linear sync log for a push that has no entry. Each 503 counts as a failed delivery to Linear (see **Linear stopped delivering**).
- **Tracker change not applied** — read the sync log (`/api/sync-logs`, `/api/monday-sync-logs`). A Task that holds a tracker's change with no sync-log line for it has `could not record the ... sync log entry` in the function log instead. A Monday.com 401 usually means the webhook was not created by the monday app, or a proxy rewrote the `Host` header.
- **Task save or move answered "The change was saved, but the audit log could not be written."** — the Task was stored and pushed to Linear and Monday.com like any other save, but it has no audit entry. The Task API answers 503 with that message, and on the Project page the new-Task form and the Task board show it. An `[audit] tasks.create` or `[audit] tasks.update` line in the function log names the Task and the correlation id. Do not repeat the save: the Task is already on the Project's board as saved (ticket 37).

## Incident checklist

1. Capture `correlationId` from the failing request.
2. Open `/dashboard/audit-log?correlationId=<id>` to list that request's entries.
3. Confirm which outside service failed (Resend, Stripe, Slack, Figma, a tracker) and whether it is connected on `/dashboard/connections`.
4. Retry only idempotent writes; do not re-approve already decided gates. Resolve an `unknown` gate against the provider's own records first.

## Hosted operations

AgencyOS is hosted on Vercel, and a merge to `main` may deploy to Production; only the owner can see the project's production branch setting. The steps below follow Vercel's documentation as it read on 2026-12-14 and the code as it is now. On the hosted site the owner has run the health check, read the logs in the ten-minute check of 2026-12-17, and pointed an uptime monitor at the health check on 2026-12-18 ([ship checklist](ship-checklist.md#what-only-the-owner-can-do-in-order), steps 8 to 10). Rolling back, stopping access and the steps after an incident have not been carried out there yet. Vercel can rename a menu; each entry links the page it was written from.

Getting data back (MongoDB backups and restore) is in [Data safety](data-safety.md).

### Health check

`GET /api/health` needs no sign-in. It sends one `ping` to MongoDB through the app's own connection. It reads and writes no data.

| Answer | Meaning |
| --- | --- |
| 200 `{"status":"ok"}` | The deployment is serving requests and MongoDB answered |
| 503 `{"status":"unavailable"}` | The app is running, but MongoDB did not answer within 2 seconds or the connection failed |
| Anything else | The route did not answer and Vercel answered instead. For example, Vercel answers 503 `DEPLOYMENT_PAUSED` while the project is paused |

The body never holds more than the status. Each function instance reuses an `ok` answer for 5 seconds and an `unavailable` answer for 2 seconds, and requests that arrive together share one check, so however often the route is called, each instance sends at most one `ping` every 2 seconds. It says nothing about sign-in or the outside services: those are on `/dashboard/connections`.

After a deployment:

1. Run `curl -i https://<production domain>/api/health`.
2. Expect `200` and `{"status":"ok"}`. A new function instance opens its database connection on the first request. If that takes longer than 2 seconds the first answer is 503: ask again a few seconds later before treating it as down.
3. If it stays 503, find the line `[health] database check failed: <error class>` in the function log ([Hosted logs](#hosted-logs)). The line holds the error's class and never its message, because a database error message can contain the connection string. Only the request that ran the check carries the line; the 503 answers reused from it in the next 2 seconds carry none.
   - `HealthCheckTimeoutError`: MongoDB did not answer within 2 seconds.
   - `MongooseServerSelectionError`: no MongoDB server could be reached from Vercel. For example the database's network rules do not allow it, the database is stopped, or the host in `MONGODB_URI` is wrong.
   - `MongoParseError`: `MONGODB_URI` is not a valid connection string.
   - `Error`: `MONGODB_URI` is not set for this deployment, or it is a `mongodb+srv://` string whose host name does not exist.
   - Any other name is the database driver's own error class.
4. Sign in and open `/dashboard/connections`.

From an uptime monitor:

1. Point it at `GET https://<production domain>/api/health`. Send no credentials.
2. Use the production domain. Vercel's Standard Protection protects the generated deployment URLs and leaves the production domain open ([Deployment Protection](https://vercel.com/docs/deployment-protection)). If the project is set to protect all deployments, the production domain is protected too, and the monitor cannot reach the route without Vercel's Protection Bypass for Automation.
3. Count status 200 as up and everything else as down.
4. Allow 10 seconds for an answer and alert after two failures in a row, so one slow first request does not raise an alarm.

### Hosted logs

Where they are ([Runtime Logs](https://vercel.com/docs/logs/runtime)):

1. In the Vercel dashboard, select the project and open **Logs** in the sidebar.
2. Narrow the list with the filters: Environment (`production`), Timeline, Request Path, Status Code, Level. The free text search covers only the log message and the request path. Times are in UTC.
3. Click a row. The details show the Request Id, the status, the deployment, and under **Log Messages** every line that request wrote.
4. To watch requests as they happen, turn on Live mode. From a linked project directory, `vercel logs --environment production --query 'level:error' --since 1h` prints recent entries without the dashboard.

How long Vercel keeps runtime logs depends on the plan: 1 hour on Hobby, 1 day on Pro, 3 days on Enterprise, and 30 days with Observability Plus. Copy what you need while the incident is still recent.

What AgencyOS writes there. All of it goes to the error output, so Vercel files it under level Error. Each line starts with its source, except the lines Auth.js adds after one of its own and the lines Mastra writes itself:

| Line starts with | Written when |
| --- | --- |
| `[health]` | A health check failed. Error class only |
| `[policy-gates]` | A gate or its outcome is recorded but a log entry or notice after it failed, the error entry of a failed or unknown approval included (the approval still answers 502 or 503). `the policyGates.request entry failed`: the gate is pending in the approval queue and its request answered as usual, but the audit log most likely has no entry for the request; do not request the action again, or a second gate is queued. `the policyGates.deny entry failed`: the gate is denied and the denial answered as usual. `the sendSowToClient entry failed`: the SOW send's `sow_send` gate is stored and waits in the approval queue, and the send answered with it; do not send the SOW again. Also written when an approved gate's action could not read the records it needs, so nothing was sent and the gate is recorded failed; when the Deposit request store was not ready; or when a Checkout Session AgencyOS could not record was not expired. Every line but the store's carries the gate id |
| `[project-artifacts]` | A brief, SOW or MVP scaffold is stored, but its audit entry could not be written. The line reads `artifact <id> is stored, but the <createProjectBrief, generateSOW or buildMVPScaffold> entry failed: <error class>`, never the error's message. The create answered as usual (the route 201; on the Project page the form shows no message and the page lists the artifact; a kickoff Job records it and goes on), but the audit log most likely has no entry for it; do not create it again, or the Project gets a second one |
| `[linear-sync]`, `[monday-sync]` | A sync log entry could not be recorded |
| `[slack-notifier]` | The record of a Slack notice could not be written |
| `[operator-pilot]` | An operator pilot failure ([operator pilot](operator-pilot.md)) |
| `[audit]` | A Client, Project or Task write, or a client pipeline run, whose audit entry could not be written. The line names the action, the record (for a Task write, the Task; for a pipeline run, the Client) and the correlation id, and ends `undone` or `kept`, then the error class. `undone`: nothing was saved and the operator was told so; they can try again. `kept`: the record exists without its entry, because taking it back failed too, or because it is a Task write or a pipeline run, which is never taken back (a Task write is still pushed to Linear and Monday.com like any other save); check the record before the operator repeats the action. If `/dashboard/audit-log?correlationId=<id>` lists an entry with the line's action for the record the line names anyway, MongoDB stored it before the error reached the app: after `undone` that entry describes a write that was taken back, and after `kept` the record and its entry agree ([Architecture](architecture.md), Audit trail) |
| `[agents]` | Agent chat, agent memory, the agents page or an agent tool failed. Each line holds the agent's name, an error class or both, never the error's message. `<agent name> chat failed: <error class>`: a model call for chat failed, or no text came in time (`ChatTimedOut`); it is the only line that failure leaves ([Connecting outside services](integrations.md), OpenAI). `<agent name> memory observation failed; answered from recent messages`: the Observer or Reflector call failed, and the agent answered from the thread's last 20 messages. `agent memory unavailable: <error class>`: the memory store could not be reached, and the agent answered from the browser's history ([Agent memory](agent-memory.md)). `reading agent <history, memory or notes edit> failed: <error class>`: the chat's stored history or the What I know drawer could not read or change memory. `listing specialists failed: <error class>`: the agents page could not list the specialists, and says so. `<agent name> <tool> failed and its error entry was not written (correlation <id>): <error class>`: an agent tool failed or refused the call, and its `error` entry could not be written either. The agent still gets the tool's own answer, not the log's error: for example "Web research (Exa) is not connected. Set EXA_API_KEY in the server environment." for `research exaSearch`, or the spawn cap for `project-manager spawnTeammate`. For a Task stored without its audit entry (`project-manager createTask` or `assignTask`), that is "The change was saved, but the audit log could not be written. Tell an administrator before repeating it.", and an `[audit]` line names that Task. The same line can also follow a `createTask`, `assignTask`, `openPullRequestFromTask`, `exaSearch`, `ingestDocument` or `queryKnowledge` call that did its work but could not write its `success` entry: the agent then got the log's error, and the Task, pull request or knowledge base document may exist all the same |
| `[evals]` | A Project Manager eval run started from the Evals page did not finish. Error class only ([Agent evals](evals.md)) |
| `[jobs]` | The job kickoff could not read the Client notes of the operator who started the Job, so its drafts start from the job description alone. Error class only ([One-step job kickoff](job-kickoff.md)) |
| `Error converting tool call input to JSON` | Written by Mastra itself when a model returns tool arguments that are not JSON. It gives the tool call's id and the tool's name as the model returned them and the arguments' length, never the arguments; the tool is not run |
| ``No `storage` configured on Mastra`` | Written by Mastra itself, as a warning, once per function instance, when the client pipeline first loads its workflow engine. It comes from the `mastra` instance that `src/mastra/index.ts` exports, which has no storage; the pipeline runs on an instance of its own that keeps its runs in MongoDB. It needs no action |
| `[auth][error]`, `[auth][warn]` | Written by Auth.js itself, for example `JWTSessionError` when a session cookie cannot be read. After an error it writes the error's message and stack on the lines that follow |

For a database failure the AgencyOS lines hold the error's class, not its message. A synthetic agent run whose model call fails and a knowledge base call whose embedding fails write no line: the run is left `uncertain`, and the knowledge base answers 502 with OpenAI's message ([Connecting outside services](integrations.md), OpenAI). Vercel marks every request answered with a 5xx status as an error, whether or not a line was written for it.

The function log is not the audit trail. What an operator, an agent, an approval or Stripe's webhook did is in MongoDB: AgentActionLog (collection `agentactionlogs`, shown at `/dashboard/audit-log`), the gates (collection `policygates`), and the sync logs (`/api/sync-logs`, `/api/monday-sync-logs`).

When a page fails to render, the operator sees AgencyOS's error page ("This page could not be shown") with a "Reference to quote if you report this". That reference is the error's digest, which Next.js gives so the failure can be matched in the server's log ([Next.js: error handling](https://nextjs.org/docs/app/api-reference/file-conventions/error#errordigest)): search the function log for it. The page never shows the error itself.

Following one request:

1. Note the time in UTC, the path and the status of the request that failed.
2. Find its row in **Logs** with those filters and open it. Read its Log Messages and keep the Request Id.
3. Most function log lines do not carry the correlation id; `[audit]` lines and the `[agents]` line for an agent tool's lost error entry do. Otherwise, get it from the gate: a `[policy-gates] gate <id>` line or the approval queue gives the gate id, and the gate's document holds `correlationId`. An agent chat response carries it in its `x-correlation-id` header.
4. Open `/dashboard/audit-log?correlationId=<id>` ([Correlation IDs](#correlation-ids)). Times on the page are in UTC, as in Vercel's logs.

### Rolling back a deployment

Instant Rollback points the production domain back at an earlier Production deployment without building anything ([Instant Rollback](https://vercel.com/docs/instant-rollback)).

1. In the Vercel dashboard, select the project. On the overview page, click **Instant Rollback** on the Production Deployment tile.
2. Select the deployment to go back to and click **Continue**. On the Hobby plan only the deployment just before the current one can be chosen. On Pro and Enterprise, **Choose another deployment** lists every deployment that has served production and that Vercel still keeps.
3. Check the domains the dialog lists, then click **Confirm Rollback**. The domains usually move within seconds.
4. Run the [health check](#health-check) and sign in.
5. Vercel now stops assigning the production domain to new deployments: a push to `main` no longer goes live by itself. When the fix is ready, click **Manage** on the Production Deployment tile, select the deployment to promote and click **Confirm**. That puts the deployment live and turns automatic assignment back on.

From a terminal the same two actions are `vercel rollback [deployment-id or url]` and `vercel promote [deployment-id or url]`.

A rollback does not undo:

- **Database writes.** Clients, Projects, Tasks, gates and logs stay as the newer code left them, and the older code now reads them. To get data back see [Data safety](data-safety.md).
- **Anything already sent or charged.** Emails Resend accepted, Checkout Sessions and payments in Stripe, Slack notices, tracker issues and items, and GitHub pull requests stay as they are.
- **Settings held by the outside services**, such as webhook subscriptions and the GitHub OAuth App.

A rollback does undo environment variable changes made since that deployment was built: the deployment keeps the values it was built with. If you removed an operator from the allowlist or rotated a secret after it was built, the rollback brings the old value back. Check the allowlist after every rollback ([Stopping access quickly](#stopping-access-quickly)).

### Stopping access quickly

What the code does: only a GitHub account whose numeric id is in `AGENCYOS_GITHUB_ADMIN_IDS` or `AGENCYOS_GITHUB_OPERATOR_IDS` can sign in, and the lists are read again on every `/dashboard` and `/portal` page request and every API session check. A session whose id is no longer listed gets 401 from the API and is sent to `/signin` by the pages. Every session also ends 7 days after its sign-in, however often its cookie is issued again. The lists are environment variables, and on Vercel a changed variable applies only to new deployments ([Environment variables](https://vercel.com/docs/environment-variables)). So access ends when a deployment built after the change is live, not when you save the variable.

To take one operator's access away:

1. In the project's environment variable settings, remove that account's numeric id from `AGENCYOS_GITHUB_ADMIN_IDS` and `AGENCYOS_GITHUB_OPERATOR_IDS`, in every environment that has them.
2. Redeploy: open **Deployments**, click the ellipsis on the current Production deployment, select **Redeploy** and confirm ([Managing Deployments](https://vercel.com/docs/deployments/managing-deployments)). The build runs lint, the typecheck and the tests first, so this takes minutes. If the project is in a rolled-back state, check that the new deployment became the current one; if it did not, promote it with **Manage** ([Rolling back a deployment](#rolling-back-a-deployment)).
3. When the new deployment is live, the operator's existing session stops working on their next request, and they cannot sign in again.
4. Deployments built before the change keep the old list. Check that the project's Deployment Protection covers the generated deployment URLs, and do not roll back to one of those deployments.

To stop everyone at once, without waiting for a build:

1. In the project's **Settings**, on the **General** page, select **Pause Project**, type the project name and confirm ([Managing projects](https://vercel.com/docs/projects/managing-projects)). It needs the Owner or Member role, or Project Administrator on this project.
2. Vercel answers every request to the production deployment with 503 `DEPLOYMENT_PAUSED`. That includes the health check and the Stripe, Linear and Monday.com webhooks, so those services record failed deliveries while the project is paused.
3. Vercel documents the pause for the production deployment only, not for preview deployments or the generated URLs of older deployments. Deployment Protection is what keeps those closed.
4. To serve again, select **Resume Project** on the same page. Vercel's documentation says production resumes within a few minutes, without a redeploy.

To stop all sign-ins while the site keeps running:

1. Delete `AGENCYOS_GITHUB_ADMIN_IDS` and `AGENCYOS_GITHUB_OPERATOR_IDS`, or leave them empty, and redeploy as above. No account can sign in and every existing session stops working. The webhook routes keep accepting signed events.
2. To sign everyone out but let listed operators sign in again, replace `AUTH_SECRET` with a new random value and redeploy. Session cookies encrypted with the old secret can no longer be read.
3. Removing `AUTH_GITHUB_ID` or `AUTH_GITHUB_SECRET` is not enough. It stops new sign-ins, but a session that already exists keeps working while its id is listed, until 7 days after its sign-in. The 7 days hold for a copy of the session cookie too: a request to `/api/auth/session` issues the cookie again but does not move the sign-in time inside it. Only steps 1 and 2 end a session sooner. `docs/private-beta-auth.md` ("Removing an account") has the detail.

### After an incident

Before carrying on with normal work:

1. Run the [health check](#health-check) and confirm on `/dashboard/connections` that each service is in the state [What ships](ship-checklist.md#what-ships) lists. The page has no row for AI Gateway or the job kickoff. After a rollback the deployment runs with the variables it was built with.
2. Open the approval queue. For every gate with an unknown outcome, or one that was possibly interrupted, follow **Gate `unknown` (503)** and **Deposit gate with an unknown outcome, or possibly interrupted** under [Common failures](#common-failures). Do not approve again until the provider's own records say what happened.
3. Read the sync logs (`/api/sync-logs`, `/api/monday-sync-logs`) for the time of the incident: **Tracker change not applied**, **Tracker issue or item created twice** and **Sync log: "This change is waiting on a push of this Task"** under [Common failures](#common-failures).
4. Compare each affected Project's Deposits with the Stripe event destination's delivery log: **Deposit paid but not credited**, **Deposit shown as Payment processing** and **Stripe webhook answered 500** under [Common failures](#common-failures).
5. If the site was down or paused, check each provider's webhook delivery log for failed deliveries, and **Linear stopped delivering** under [Common failures](#common-failures).
6. Copy the function log lines for the incident before Vercel's retention removes them ([Hosted logs](#hosted-logs)).
7. If access was taken away during the incident, confirm the allowlist of the deployment that is live now ([Stopping access quickly](#stopping-access-quickly)).
8. If data looks wrong or is missing, stop writing and go to [Data safety](data-safety.md).
9. Work through the [Incident checklist](#incident-checklist) for each request that failed.
