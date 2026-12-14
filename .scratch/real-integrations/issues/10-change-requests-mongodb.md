# 10 — Change requests in MongoDB

**What to build:** Change requests survive a restart. A Mongoose model and repository behind `ChangeRequestRepository`.

**Blocked by:** foundation (done)

**Status:** done (pull request #38, merged December 10)

**Owns:** `src/lib/change-requests/` (all files).

- `decide` becomes compare-and-set on the status the actor is allowed to act on, so the agency and the Client cannot both decide the same request.

- [ ] The Mongoose repository passes the same contract tests as the in-memory one (the in-memory run always; the MongoDB run behind `MONGODB_TEST_URI`, loopback only, as in `src/lib/agent-runs/mongoose-agent-run-repository.test.ts`)
- [ ] Every query is scoped by `tenantId`; a malformed id returns null instead of throwing
- [ ] Two concurrent decisions cannot both succeed (compare-and-set in one update)
- [ ] The factory constructs no in-memory repository and keeps no records in a module variable
- [ ] Own tests, `npx tsc --noEmit` and `npx eslint` on the owned files pass

