# 03 — Figma adapter

**What to build:** A real Figma client behind `FigmaClient` for the design review deep-link (ADR-0006).

**Blocked by:** foundation (done)

**Status:** done (pull request #38, merged December 10)

**Owns:** `src/lib/figma/figma-client.ts`, `figma-http-client.ts`, `figma-http-client.test.ts`, `figma-client.fake.ts`, `figma-client.test.ts`, `get-figma-client.ts`; in `src/lib/design-reviews/`: the Figma call inside `design-review-service.ts`, and `design-review-service.test.ts` and `design-reviews-api.test.ts` where they use the fake. Nothing else.

- `getFile({ fileKey })` returns `{ key, name }`. Use the lightest documented endpoint that returns the file name.
- A missing file keeps the current wording: `Figma file "<key>" was not found. Check the link and token access.` A file the token cannot open gets its own clear message.
- The factory no longer seeds a demo file.
- The adapter retries reads itself. Remove the extra `withRetry` wrapper in `design-review-service.ts` so a rate-limited call is not retried nine times; keep the behaviour that a Figma failure is logged to the action log and surfaces as `FigmaAttachError`. Move the retry test to the adapter.
- `verifyFigmaConnection` uses the documented "me" endpoint.

- [ ] The request matches the official documentation: URL, method, auth header, body encoding and fields
- [ ] A 2xx maps to the port's return type; a malformed success body is an error, not a guess
- [ ] A refusal (4xx) is a `FigmaClientError` with `outcome: "not_performed"` and the provider's own explanation; a 5xx or lost write is `unknown`
- [ ] No credential appears in any error message (assert it in a test)
- [ ] The factory returns the HTTP adapter when configured and a disconnected client otherwise
- [ ] The in-memory client lives in `figma-client.fake.ts` with unchanged behaviour and no non-test file imports it
- [ ] `verifyFigmaConnection` makes one read-only identity call
- [ ] Own tests, `npx tsc --noEmit` and `npx eslint` on the owned files pass

