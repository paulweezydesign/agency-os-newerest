# 06 — GitHub adapter

**What to build:** A real GitHub client behind `GitHubClient`, so the Project Manager agent can open a branch and a pull request on a Project's bound repository. It never merges (ADR-0004).

**Blocked by:** foundation (done)

**Status:** done (pull request #38, merged December 10)

**Owns:** `src/lib/github/github-client.ts`, `github-http-client.ts`, `github-http-client.test.ts`, `github-client.fake.ts`, `github-client.test.ts`, `get-github-client.ts`, `open-pr-from-task.ts`, `open-pr-from-task.test.ts`, and the fake's import lines in `src/mastra/agents/project-manager.test.ts`, `src/mastra/index.test.ts` and `src/mastra/tools/github-tools.test.ts`. Nothing else.

- GitHub refuses a pull request whose head has no commits beyond its base. `createBranch` gains an optional `initialCommitMessage`; when given, the branch is created with one empty commit on top of `fromRef`. `openPullRequestFromTask` passes one.
- Opening from a Task must be safe to run again after a partial failure: an existing branch is reused, and an existing open pull request for that head is returned instead of failing.
- Validate `repo` as `owner/name`; reject empty, `.` and `..` segments; encode each segment.
- GitHub has no idempotency keys, so writes are never retried automatically.
- `verifyGitHubConnection`: pick an endpoint that works for the token types GitHub documents for this use.

- [ ] The request matches the official documentation: URL, method, auth header, body encoding and fields
- [ ] A 2xx maps to the port's return type; a malformed success body is an error, not a guess
- [ ] A refusal (4xx) is a `GitHubClientError` with `outcome: "not_performed"` and the provider's own explanation; a 5xx or lost write is `unknown`
- [ ] No credential appears in any error message (assert it in a test)
- [ ] The factory returns the HTTP adapter when configured and a disconnected client otherwise
- [ ] The in-memory client lives in `github-client.fake.ts` with unchanged behaviour and no non-test file imports it
- [ ] `verifyGitHubConnection` makes one read-only identity call
- [ ] Own tests, `npx tsc --noEmit` and `npx eslint` on the owned files pass

- [ ] No code path calls a merge endpoint
