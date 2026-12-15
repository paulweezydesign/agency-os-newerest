# 07 — The portal handlers create the example Client before they check who asks

**What to build:** Make the two portal handlers check the caller first, and stop them writing the demo Client "Acme Co" into the real database at all outside local demo.

**Status:** needs-triage (the owner decides what replaces the seed Client link before the client portal is opened; the reordering itself is fully specified)

**Found:** December 14, during the private-beta readiness work (access-before-storage check).

**The fault.** Both handlers in `src/lib/portal/portal-api.ts` call `ensureSeedPortalClient` first and check access second:
- `handleListPortalProjects`: `ensureSeedPortalClient` at `:34`, `resolvePortalAccess` at `:35-42`.
- `handleGetPortalProject`: `ensureSeedPortalClient` at `:60`, `resolvePortalAccess` at `:61-68`.

`ensureSeedPortalClient` (`src/lib/portal/ensure-seed-client.ts:8-22`) reads the Client with the fixed id `SEED_CLIENT_ID` (`src/lib/auth/seed-users.ts:4`) in `tenant-default` (`DEFAULT_TENANT_ID`, `seed-users.ts:1`), whatever the caller's tenant, and if it is missing creates a Client named "Acme Co" with that id (`ensure-seed-client.ts:17-21`). The create passes no actor, so no audit entry is written (`src/lib/clients/client-service.ts:47-66`, `src/lib/agent-action-logs/write-entry.ts:57-58`). Once it exists, later calls only read it. If someone deletes it, the next call creates it again.

**Who can reach it.** Only the two portal pages call these handlers (`src/app/(portal)/portal/page.tsx:21`, `src/app/(portal)/portal/projects/[projectId]/page.tsx:31`), and both check `resolvePortalAccess` and redirect before calling (`page.tsx:14-19`, `[projectId]/page.tsx:24-29`). The page guard checks the same before that (`src/middleware.ts:39-46`). `resolvePortalAccess` allows only role `client` with a seed link (`src/lib/auth/portal-access.ts:26-37`), and the only such account is the local demo seed user `user-client` (`seed-users.ts:35-43`, `:54-55`). A GitHub sign-in is always `admin` or `agent-operator` (`src/lib/auth/operator-identity.ts:28-33`). Signed-out callers and operators are redirected before the handler runs.

So, as the code ships: a signed-out caller cannot trigger the write, and nobody on a hosted build can. In local demo, the demo Client user writes "Acme Co" into the local database on first visit, which is intended. The handler order is only visible to a direct caller of the handler, such as a future API route or page that forgets the page-level check. `src/lib/portal/portal-api.test.ts` does not pin it: its `setup` creates the seed Client before every case (`:34-38`), so the operator-refused case (`:84-100`) cannot see whether a write happened.

In the private beta: no (`docs/ship-checklist.md`: "The client portal works only in local development. No hosted account can have the Client role."). Later, once real Client accounts are added to the portal: every portal visit would make sure a demo Client "Acme Co" exists in `tenant-default` of the production database, written without an audit entry, and any new caller of these handlers that skips the page check would let a signed-out request write it.

**The fix.**
1. **Reorder (fully specified).** In both handlers move `ensureSeedPortalClient` after the `access.status === "redirect"` return, in `src/lib/portal/portal-api.ts`. Callers do not change.
2. **Stop seeding outside local demo (owner's choice of how).** Options: (a) call `ensureSeedPortalClient` only when `isLocalDemoAuthEnabled(process.env.NODE_ENV, process.env.AGENCYOS_ENABLE_DEMO_AUTH)` (`src/lib/auth/operator-identity.ts:13`) is true; (b) move seeding out of the request path into a local seed script; (c) leave it until the portal gets real Client accounts, when the seed link (`findSeedClientIdForUser`) has to be replaced anyway. Recommended: (a) now, as it is one condition and keeps local demo working.

**How to prove it.** In `src/lib/portal/portal-api.test.ts`, add cases that start from an empty Client repository (do not use `setup`'s seed Client): call each handler with `session: null` and with an `agent-operator` session, and assert the result is 401 / 403 and `clients.get(DEFAULT_TENANT_ID, SEED_CLIENT_ID)` is still `null`. Both fail today. If option 2(a) is taken, add a case with a `client` session and the demo flag off that asserts no Client is created.

**Not in this ticket.** Replacing the seed Client link with a real Client-account mapping for the portal. The UAT, change-request and design-review handlers that also use `findSeedClientIdForUser` (they do not create a Client). Ticket 06 (Server Actions).

## Comments

- December 14, after this ticket was written: two first visits to the portal at the same moment both tried to create the example Client, and the second failed with a duplicate-key error and a 500 (seen in the browser check under load). `ensureSeedPortalClient` now returns the Client the other visit created (`src/lib/portal/ensure-seed-client.ts`, with `ensure-seed-client.test.ts`). The fault above is unchanged: the write still comes before the access check.
