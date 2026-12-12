# 11 — UAT checklists in MongoDB

**What to build:** UAT checklists and sign-off survive a restart. Today the service and its storage are one in-memory object; split them into `createUatService({ checklists, projects })` and a `UatRepository` port with a Mongoose implementation.

**Blocked by:** foundation (done)

**Status:** done (pull request #38, merged December 10)

**Owns:** `src/lib/uat/` (all files).

- One checklist per Tenant and Project. Creating one replaces an unsigned checklist; a signed-off checklist cannot be replaced (`UatStateError`), because the sign-off is the Client's acceptance record.
- Completing an item and signing off are single atomic updates. Sign-off succeeds only when every item is complete and it has not been signed off.
- `createInMemoryUatService` goes away; tests build the service with the in-memory repository.

- [ ] The Mongoose repository passes the same contract tests as the in-memory one (the in-memory run always; the MongoDB run behind `MONGODB_TEST_URI`, loopback only, as in `src/lib/agent-runs/mongoose-agent-run-repository.test.ts`)
- [ ] Every query is scoped by `tenantId`; a malformed id returns null instead of throwing
- [ ] Two concurrent decisions cannot both succeed (compare-and-set in one update)
- [ ] The factory constructs no in-memory repository and keeps no records in a module variable
- [ ] Own tests, `npx tsc --noEmit` and `npx eslint` on the owned files pass

