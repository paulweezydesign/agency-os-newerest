# 04 — Exa adapter

**What to build:** A real Exa client behind `ExaClient` for the Research teammate agent.

**Blocked by:** foundation (done)

**Status:** done (pull request #38, merged December 10)

**Owns:** `src/lib/exa/exa-client.ts`, `exa-http-client.ts`, `exa-http-client.test.ts`, `exa-client.fake.ts`, `exa-client.test.ts`, `get-exa-client.ts`, and the Exa fake's import lines in `src/mastra/agents/teammates.test.ts` and `src/mastra/tools/search-tools.test.ts`. Nothing else.

- `search({ query, numResults? })` returns `{ title, url, snippet }[]`. Ask Exa for the smallest content that yields a useful snippet and bound the snippet length.
- An empty query is an `ExaClientError` before any request.
- Every Exa call is billed. Export a verify function only if Exa documents a free identity endpoint; otherwise export none and say so in the report.

- [ ] The request matches the official documentation: URL, method, auth header, body encoding and fields
- [ ] A 2xx maps to the port's return type; a malformed success body is an error, not a guess
- [ ] A refusal (4xx) is a `ExaClientError` with `outcome: "not_performed"` and the provider's own explanation; a 5xx or lost write is `unknown`
- [ ] No credential appears in any error message (assert it in a test)
- [ ] The factory returns the HTTP adapter when configured and a disconnected client otherwise
- [ ] The in-memory client lives in `exa-client.fake.ts` with unchanged behaviour and no non-test file imports it
- [ ] `A verify function, if Exa has a free one,` makes one read-only identity call
- [ ] Own tests, `npx tsc --noEmit` and `npx eslint` on the owned files pass

