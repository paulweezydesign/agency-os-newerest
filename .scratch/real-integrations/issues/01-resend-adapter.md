# 01 — Resend adapter

**What to build:** A real Resend client behind `ResendClient`, so an approved client email is actually sent. See `../spec.md` for the rules and adapter conventions.

**Blocked by:** foundation (done)

**Status:** done (pull request #38, merged December 10)

**Owns:** `src/lib/email/resend-client.ts`, `resend-http-client.ts`, `resend-http-client.test.ts`, `resend-client.fake.ts`, `resend-client.test.ts`, `get-resend-client.ts`, and the fake's import line in `src/lib/client-pipeline/client-pipeline-service.test.ts`. Nothing else.

- `sendEmail({ to, subject, body, clientId?, idempotencyKey? })` returns `{ id }`.
- Sends plain text from `AGENCYOS_EMAIL_FROM`, with `AGENCYOS_EMAIL_REPLY_TO` when set.
- `idempotencyKey` goes in the header Resend documents; only then is the write `retry: "safe"`.
- Reject an implausible recipient with `ResendClientError` before any request, as the fake does.
- `verifyResendConnection`: check what a sending-only API key is allowed to read and handle that case with a clear message.

- [ ] The request matches the official documentation: URL, method, auth header, body encoding and fields
- [ ] A 2xx maps to the port's return type; a malformed success body is an error, not a guess
- [ ] A refusal (4xx) is a `ResendClientError` with `outcome: "not_performed"` and the provider's own explanation; a 5xx or lost write is `unknown`
- [ ] No credential appears in any error message (assert it in a test)
- [ ] The factory returns the HTTP adapter when configured and a disconnected client otherwise
- [ ] The in-memory client lives in `resend-client.fake.ts` with unchanged behaviour and no non-test file imports it
- [ ] `verifyResendConnection` makes one read-only identity call
- [ ] Own tests, `npx tsc --noEmit` and `npx eslint` on the owned files pass

