# 09 — Design reviews in MongoDB

**What to build:** Design reviews survive a restart. A Mongoose model and repository behind `DesignReviewRepository`, following `src/lib/project-artifacts/` for style.

**Blocked by:** 03 — Figma adapter

**Status:** done (pull request #38, merged December 10)

**Owns:** `src/lib/design-reviews/` (all files).

- The decision and annotation updates become compare-and-set on status, so a review cannot be decided twice or annotated after a decision.
- `get-design-review-service.ts` uses the Mongoose repository, the Mongoose action log repository and `getFigmaClient()`.

- [ ] The Mongoose repository passes the same contract tests as the in-memory one (the in-memory run always; the MongoDB run behind `MONGODB_TEST_URI`, loopback only, as in `src/lib/agent-runs/mongoose-agent-run-repository.test.ts`)
- [ ] Every query is scoped by `tenantId`; a malformed id returns null instead of throwing
- [ ] Two concurrent decisions cannot both succeed (compare-and-set in one update)
- [ ] The factory constructs no in-memory repository and keeps no records in a module variable
- [ ] Own tests, `npx tsc --noEmit` and `npx eslint` on the owned files pass

