# 08 — Monday adapter

**What to build:** A real Monday client behind `MondayClient` for the tracker mirror (ADR-0003).

**Blocked by:** foundation (done)

**Status:** done (pull request #38, merged December 10)

**Owns:** `src/lib/monday-sync/monday-client.ts`, `monday-http-client.ts`, `monday-http-client.test.ts`, `monday-client.fake.ts`, `get-monday-client.ts`, and the fake's import lines in `src/lib/monday-sync/push-task-to-monday.test.ts` and `with-monday-task-sync.test.ts`. Also the single import line in `get-monday-runtime.ts` that names the in-memory client: point it at the new `.fake` file so the tree still compiles. That is a stop-gap; the mirroring package replaces it with the real factory. Change nothing else in the runtime, sync log, webhook or mapping files.

- `createItem` and `updateItem` on board `MONDAY_BOARD_ID`, with the API version header Monday documents.
- Status goes to the status column (`MONDAY_STATUS_COLUMN_ID`, default `status`) using the labels in `MONDAY_STATUS_LABEL_TODO`, `_IN_PROGRESS` and `_DONE` (defaults `Not started`, `Working on it`, `Done`).
- Description and assignee are mirrored only when `MONDAY_DESCRIPTION_COLUMN_ID` and `MONDAY_ASSIGNEE_COLUMN_ID` are set. The assignee column is a text column, because AgencyOS assignees include teammate agents that are not Monday users.
- `updateItem` sends only the fields it was given.
- Add `MondayClientError`. A GraphQL error inside a 200 is a failure.
- Mutations are not idempotent, so writes are never retried automatically.
- `getMondayClient()` is a new factory following the conventions.
- `verifyMondayConnection` reads the authenticated account.

- [ ] The request matches the official documentation: URL, method, auth header, body encoding and fields
- [ ] A 2xx maps to the port's return type; a malformed success body is an error, not a guess
- [ ] A refusal (4xx) is a `MondayClientError` with `outcome: "not_performed"` and the provider's own explanation; a 5xx or lost write is `unknown`
- [ ] No credential appears in any error message (assert it in a test)
- [ ] The factory returns the HTTP adapter when configured and a disconnected client otherwise
- [ ] The in-memory client lives in `monday-client.fake.ts` with unchanged behaviour and no non-test file imports it
- [ ] `verifyMondayConnection` makes one read-only identity call
- [ ] Own tests, `npx tsc --noEmit` and `npx eslint` on the owned files pass

