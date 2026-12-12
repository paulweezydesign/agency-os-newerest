# 02 — Slack adapter and notifier

**What to build:** A real Slack client behind `SlackClient`, and a notifier that does nothing when Slack is not connected.

**Blocked by:** foundation (done)

**Status:** done (pull request #38, merged December 10)

**Owns:** `src/lib/slack/slack-client.ts`, `slack-http-client.ts`, `slack-http-client.test.ts`, `slack-client.fake.ts`, `get-slack-client.ts`, `get-slack-notifier.ts`, `get-slack-notifier.test.ts`, `notify.ts`, `notify.test.ts`, `wiring.test.ts` (the Slack fake's import line only), and the notifier wiring in `src/lib/projects/get-project-service.ts`. Nothing else.

- `chat.postMessage` with the bot token. A 200 with `ok: false` is a `SlackClientError` carrying Slack's error code.
- Check what Slack's `metadata` parameter requires. If the notifier's free-form metadata cannot be sent in that shape, do not send it; it stays in the action log.
- `getSlackNotifier(actionLogs)` returns the real notifier when Slack is connected, with the channel from `SLACK_CHANNEL` or `#agencyos-ops`. When Slack is not connected it returns a notifier whose three methods resolve without calling anything and without writing an action log.
- `safePost` stays fail-open: a Slack failure is written to the action log and never thrown.
- `get-project-service.ts` uses `getSlackNotifier`. The Linear and Monday runtimes and the policy gate service are switched by later packages; leave them.
- `verifySlackConnection` uses `auth.test`.

- [ ] The request matches the official documentation: URL, method, auth header, body encoding and fields
- [ ] A 2xx maps to the port's return type; a malformed success body is an error, not a guess
- [ ] A refusal (4xx) is a `SlackClientError` with `outcome: "not_performed"` and the provider's own explanation; a 5xx or lost write is `unknown`
- [ ] No credential appears in any error message (assert it in a test)
- [ ] The factory returns the HTTP adapter when configured and a disconnected client otherwise
- [ ] The in-memory client lives in `slack-client.fake.ts` with unchanged behaviour and no non-test file imports it
- [ ] `verifySlackConnection` makes one read-only identity call
- [ ] Own tests, `npx tsc --noEmit` and `npx eslint` on the owned files pass

- [ ] With Slack not connected, a budget alert produces no Slack call and no action log entry
