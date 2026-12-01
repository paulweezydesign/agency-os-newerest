# Operator pilot: one lead, no automatic sends

The operator pilot is an explicit opt-in separate from the verified demo. It uses the existing AgencyOS operator sign-in, but independent lead records and a dedicated MongoDB database. The legacy client pipeline doesn't read pilot leads. No agents, payments, email provider, or policy-gate dispatch are wired into the pilot.

## Configure for a fictional rehearsal

1. Start a disposable MongoDB you own, with a database named `agencyos_pilot_local` (or another dedicated `agencyos_pilot_*` name). For a private Preview normally use a dedicated database user scoped to that database. The narrowly scoped synthetic exception is described below. The user needs only the pilot database's read/write access. Don't use an existing development or customer database. Confirm the exact Atlas project, organization, cluster, user and effective database before connecting.
2. Keep the normal `MONGODB_URI` configuration for the core app. In ignored local environment configuration, or as branch-only settings for a separately approved protected Vercel Preview, set `AGENCYOS_OPERATOR_PILOT=true` and `AGENCYOS_OPERATOR_PILOT_MONGODB_URI` to the pilot connection string. Name the database explicitly in the URI. The pilot rejects an implicit name or the core database name. Keep `AGENCYOS_OPERATOR_PILOT_REAL_LEADS` unset and the dry-run workflow flag off on the **pilot** branch only. Never paste a URI or its password into a ticket or chat.
3. Locally use `npm ci` and run `npm run dev -- --hostname 127.0.0.1`, using the repository's development-only sign-in configuration. Local seed credentials are for loopback rehearsal only. For hosted testing, use protected Preview, numeric GitHub operator allowlisting and the exact Preview hostname/callback. Vercel Production and non-Preview production builds cannot enable the pilot; the existing verified dry-run deployment is excluded.
4. Open `/dashboard/operator-pilot`. Create **Sonoran Outdoor Co.** with `sonoran@example.test`, verify **Unscored**, then enter an explicit score and reason (for example 70, “Website and inquiry flow fit; confirm launch date and brand assets”). Save a subject and message asking those questions. Approve the shown revision for manual follow-up and confirm the UI says nothing was sent.
5. Open the lead URL in a fresh browser profile, sign in as the operator, and compare draft ID, text, decision, actor and UTC timestamp. Test decline on a separate revision. Repeat one approval concurrently and verify exactly one history entry. Check a non-operator cannot use the API or open the screen. An explicit score of 0 should be displayed and recommend disqualification, not show as unscored.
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

## Storage and limits

The lead, current state and append-only decision history are written in one tenant-and-version-checked MongoDB document replacement. Duplicate requests with identical IDs and contents do not create extra history; a reused ID with different contents or stale version returns a conflict. A new draft revision preserves earlier audit entries and resets the current decision. Mongo is the source of truth; the URL, not client storage, identifies the record.

This is a one-operator pilot: the list is limited to 50 recent leads and history is capped at 50 changes per lead. No deletion, archive UI, contractual retention policy, hosted Mongo verification, live provider send, or public rollout is implied by local automated results.
