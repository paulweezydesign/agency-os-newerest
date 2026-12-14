# 16 — A model reply that never ends keeps the chat request open

**What to build:** Give agent chat a time limit of its own, so a model call that neither answers nor fails ends with a message instead of holding the request until the platform cuts it.

**Status:** needs-triage (the owner picks the limit; it only matters once the AI model is connected)

**Found:** December 14, by the author of the agent chat fix and its independent check. Not re-checked by a second agent: re-read the cited lines before acting.

**The fault.** `streamReply` waits for the first piece of text before it answers, so that a model call that fails early becomes an error status (`src/lib/agents/project-manager-chat-api.ts:112-149`). It waits with no limit: `nextText` loops on `iterator.next()` until the model sends text, ends or fails (`:128-141`). The same holds for each later piece (`:153-`), and for the reply without streaming (`generateReply`, `:91`). Neither the handlers nor the route set a deadline or pass an abort signal (`src/app/api/agents/[name]/chat/route.ts:105`; no `maxDuration`, no `AbortSignal` in these files).

So a model that accepts the request and then sends nothing keeps the request open until the provider gives up or the hosting platform ends the function. The page shows the operator's message with no reply and no error until then, and what it shows at that point depends on how the platform cut the request.

In the private beta: no. While `OPENAI_API_KEY` is unset the route answers 503 before any agent is built (`src/lib/agents/project-manager-chat-api.ts:51-54`). It starts to matter when the key is set.

**The fix.** Race the wait for the first text, and each later wait, against a timer in `streamReply`, and the whole call in `generateReply`. On expiry: stop the model's stream (`iterator.return()`, as the `cancel` handler already does), log `[agents] <name> chat failed: <class>` with a timeout class, and answer the same way as a failed call: 502 before any text, an errored stream after it. The limit must sit under the platform's own function limit, so read that limit for the deployment's plan first and set `maxDuration` on the route to match. Suggested: 60 seconds to the first text, 30 seconds between pieces.

**How to prove it.** In `src/lib/agents/project-manager-chat-api.test.ts`, with fake timers: an agent whose text stream never yields answers 502 once the limit passes and its generator's `finally` ran; one that yields some text and then stalls errors the stream; a slow but steady reply is not cut. Then the route test for the 502 body.

**Not in this ticket.** What Mastra itself writes to the log when a model call fails (ticket 10). Retrying a failed reply. A limit on how long a reply may be.
