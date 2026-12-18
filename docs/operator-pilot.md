---
title: "Operator pilot: one lead, no automatic sends"
---

The operator pilot is an explicit opt-in separate from the verified demo. It uses the existing AgencyOS operator sign-in, but independent lead records and a dedicated MongoDB database. The legacy client pipeline doesn't read pilot leads. No payments, email provider, or policy-gate dispatch are wired into the pilot. No agent runs unless the separate, default-off [AI draft suggestions](#optional-ai-draft-suggestions-fictional-leads-only) switch is on.

## Configure for a fictional rehearsal

1. Start a disposable MongoDB you own, with a database named `agencyos_pilot_local` (or another dedicated `agencyos_pilot_*` name). For a private Preview normally use a dedicated database user scoped to that database. The narrowly scoped synthetic exception is described below. The user needs only the pilot database's read/write access. Don't use an existing development or customer database. Confirm the exact Atlas project, organization, cluster, user and effective database before connecting.
2. Keep the normal `MONGODB_URI` configuration for the core app. In ignored local environment configuration, or as branch-only settings for a separately approved protected Vercel Preview, set `AGENCYOS_OPERATOR_PILOT=true` and `AGENCYOS_OPERATOR_PILOT_MONGODB_URI` to the pilot connection string. Name the database explicitly in the URI. The pilot rejects an implicit name or the core database name. Keep `AGENCYOS_OPERATOR_PILOT_REAL_LEADS` unset and the dry-run workflow flag off on the **pilot** branch only. Never paste a URI or its password into a ticket or chat.
3. Locally use `npm ci` and run `npm run dev -- --hostname 127.0.0.1`, using the repository's development-only sign-in configuration. Local seed credentials are for loopback rehearsal only. For hosted testing, use protected Preview, numeric GitHub operator allowlisting and the exact Preview hostname/callback. Vercel Production and non-Preview production builds cannot enable the pilot; the existing verified dry-run deployment is excluded.
4. Open `/dashboard/operator-pilot`. Create **Sonoran Outdoor Co.** with `sonoran@example.test`, verify **Unscored**, then enter an explicit score and reason (for example 70, “Website and inquiry flow fit; confirm launch date and brand assets”). Save a subject and message asking those questions. Approve the shown revision for manual follow-up and confirm the UI says nothing was sent.
5. Open the lead URL in a fresh browser profile, sign in as the operator, and compare draft ID, text, decision, actor and UTC timestamp. Test decline on a separate revision. Score an approved lead again and check the saved draft returns to **Awaiting review** with the earlier approval still in the history. Repeat one approval concurrently and verify exactly one history entry. Check a non-operator cannot use the API or open the screen. An explicit score of 0 should be displayed and recommend disqualification, not show as unscored.
6. Before real leads, rehearse backup and restore with this fictional record. Pause pilot writes, export the dedicated database, and retain an encrypted, access-controlled backup and recovery key outside the chosen Atlas organization's billing boundary. Restore to an empty compatible disposable target without overwriting or using the original Atlas account. Check the restored data and indexes, reopen the lead, verify exact text/IDs and no side effects, and record recovery time and backup age. Agree on retention and access. Only then consider setting `AGENCYOS_OPERATOR_PILOT_REAL_LEADS=true` in an approved private Preview without seed credentials. The rehearsal banner and .test address check are guardrails, not PII detection: use fictional names and text too.

## Temporary PR-labelled rehearsal on the original development cluster

On a separately approved, access-protected pilot Preview only, set
`AGENCYOS_OPERATOR_PILOT=true` and
`AGENCYOS_OPERATOR_PILOT_SHARED_REHEARSAL_DB=agencyos_pilot_pr32` as branch-only
settings. Leave both the dedicated pilot URI and real-leads switch unset.
The application uses the existing core connection unchanged (including its
authentication database) but opens the explicitly named PR database for all
pilot records. Do not edit `MONGODB_URI`, grant broader permissions, or widen the
network allowlist. If the existing credential cannot access that namespace,
stop. This separates test records, not credential privileges. Never use it for
real leads; remove the shared-mode setting and provision the dedicated pilot
credential before considering that step.

## Optional: AI draft suggestions (fictional leads only)

Off by default. When on, a scored lead's page shows **Suggest a draft with AI**. One click sends one request to OpenAI and puts the returned subject and message in the draft form for the operator to edit. A suggestion is not a draft. Nothing is saved as a draft until the operator saves it, approval is still a separate decision on that saved revision, and nothing is sent to the lead either way. The decision and its limits are recorded in [ADR-0009](adr/0009-operator-requested-draft-suggestions.md).

To turn it on, add two branch-only settings to the pilot environment and redeploy:

- `AGENCYOS_OPERATOR_PILOT_AI_DRAFT=true`
- `OPENAI_API_KEY`. Enter the key yourself in the server's secret settings: Vercel's environment settings, or the ignored `.env.local` for a loopback rehearsal. Never paste it into chat, a ticket, source, a `NEXT_PUBLIC_` variable or a browser request. Do not set `OPENAI_BASE_URL`.

The key must belong to an OpenAI Platform project that can call `gpt-6-astra` and has billing or credits. The app checks neither.

What leaves the server: the lead's name, its score and suggested route, and the operator's reason, sent to OpenAI's Responses API with `store:false`. The contact email, IDs, saved drafts and history are not sent. `store:false` turns off provider response storage; it is not a claim of zero data retention. For that reason suggestions are unavailable when `AGENCYOS_OPERATOR_PILOT_REAL_LEADS=true`. Use fictional names and reasons.

Limits and behaviour:

- Only a signed-in operator can ask, with one request in progress per lead. That holds even if the lead is scored again or a draft is saved while the model is working. The browser cannot supply a prompt, a model or any text.
- The request is written to the lead's history before the model is called, and the result is written after, usable or not. Repeating the same request reads the record. It never calls the model again.
- One model, `gpt-6-astra`, with no fallback, no tools, one step, no automatic retry, at most 1,500 output tokens and a 30-second deadline. A failed, slow or malformed response is recorded as "no usable draft" with no provider text. The operator can ask again or write the draft by hand.
- Each suggestion uses two of the lead's 50 history entries: the request and its result. While a request is waiting on the model, the entry for its result is held for it.
- A lead created while `AGENCYOS_OPERATOR_PILOT_REAL_LEADS=true` is marked as real on its own record. It is never sent to the model, even if real-leads mode is later turned off against the same database.
- These limits bound one request. They are **not a dollar spending cap**. Every click is a paid request, and a request that times out can still be charged. Set a budget limit in the OpenAI dashboard before the first use.

First live request: on 2026-12-06 (UTC) an operator asked for one suggestion on the hosted pilot Preview, for a fictional lead. `gpt-6-astra` returned a usable subject and message, the lead's history recorded the request and its result, and the operator saved the suggestion as a draft revision that names the suggestion it started from. That shows the provider accepts the request this code builds, and that the account, key and billing worked on that day.

Not proved yet: one live suggestion says little about quality across different leads. Timeouts, provider errors and unusable output have only been exercised in automated tests, which intercept every HTTP request. If the switch is on but the server has no key, asking answers "not configured" and changes nothing.

To turn it off, remove `AGENCYOS_OPERATOR_PILOT_AI_DRAFT` and redeploy. Earlier suggestions stay in each lead's history.

## Storage and limits

The lead, current state and append-only decision history are written in one tenant-and-version-checked MongoDB document replacement. Duplicate requests with identical IDs and contents do not create extra history; a reused ID with different contents or stale version returns a conflict. A new draft revision preserves earlier audit entries and resets the current decision. Saving an assessment does the same: an approval or decline was made under the earlier score and reason, so the saved draft goes back to awaiting review and the earlier decision stays in the history. Mongo is the source of truth; the URL, not client storage, identifies the record.

## When something fails

The operator sees one generic message, such as "Pilot storage is unavailable" or "The model did not return a usable draft". The reason is in the server log, on a line that starts with `[operator-pilot]`. On Vercel, open the deployment's **Logs** and search for that tag. Examples:

- `[operator-pilot] lead list page: PilotStorageError: The pilot requires an explicit agencyos_pilot_* database distinct from the core database`
- `[operator-pilot] PATCH lead: PilotStorageError: Pilot database unavailable <- MongoServerSelectionError`
- `[operator-pilot] AI draft request: AI_APICallError status 401`
- `[operator-pilot] AI draft request: PilotFault: Model invocation deadline exceeded`

The line carries messages AgencyOS wrote itself. For a database driver or model provider error it carries only the error's class, code and HTTP status, never its message, because those can include a host, part of a connection string or request data. Lead names, emails, drafts and keys are never logged. Sign-in failures, validation errors, missing leads and version conflicts are not logged.

This is a one-operator pilot: the list is limited to 50 recent leads and history is capped at 50 changes per lead. No deletion, archive UI, contractual retention policy, hosted Mongo verification, live provider send, or public rollout is implied by local automated results.
