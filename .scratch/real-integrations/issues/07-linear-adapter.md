# 07 — Linear adapter

**What to build:** A real Linear client behind `LinearClient` for the tracker mirror (ADR-0003).

**Blocked by:** foundation (done)

**Status:** done (pull request #38, merged December 10)

**Owns:** `src/lib/linear/linear-client.ts`, `linear-http-client.ts`, `linear-http-client.test.ts`, `linear-client.fake.ts`, `get-linear-client.ts`, and the fake's import lines in `src/lib/linear/push-task-to-linear.test.ts` and `with-linear-task-sync.test.ts`. Also the single import line in `get-linear-runtime.ts` that names the in-memory client: point it at the new `.fake` file so the tree still compiles. That is a stop-gap; the mirroring package replaces it with the real factory. Change nothing else in the runtime, sync log, webhook or mapping files.

- `createIssue` and `updateIssue` in the team `LINEAR_TEAM_ID`. Status maps to the team's workflow state of the matching type (`unstarted`, `started`, `completed`); look the states up once per client.
- Assignee is an AgencyOS name. Assign the issue only when it matches exactly one Linear user by name, display name or email, ignoring case. Otherwise leave the Linear assignee alone. A `null` assignee unassigns.
- `updateIssue` sends only the fields it was given.
- Add `LinearClientError`. A GraphQL error inside a 200 is a failure.
- Mutations are not idempotent, so writes are never retried automatically.
- `getLinearClient()` is a new factory following the conventions.
- `verifyLinearConnection` reads the authenticated account.

- [ ] The request matches the official documentation: URL, method, auth header, body encoding and fields
- [ ] A 2xx maps to the port's return type; a malformed success body is an error, not a guess
- [ ] A refusal (4xx) is a `LinearClientError` with `outcome: "not_performed"` and the provider's own explanation; a 5xx or lost write is `unknown`
- [ ] No credential appears in any error message (assert it in a test)
- [ ] The factory returns the HTTP adapter when configured and a disconnected client otherwise
- [ ] The in-memory client lives in `linear-client.fake.ts` with unchanged behaviour and no non-test file imports it
- [ ] `verifyLinearConnection` makes one read-only identity call
- [ ] Own tests, `npx tsc --noEmit` and `npx eslint` on the owned files pass

