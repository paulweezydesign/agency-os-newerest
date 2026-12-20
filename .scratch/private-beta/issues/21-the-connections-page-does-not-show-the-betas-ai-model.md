# 21 — The Connections page does not show the beta's AI model

**What to build:** A row on the Connections page for Vercel AI Gateway, which runs agent chat and agent memory on the beta, with a connection test that shows whether the gateway accepts its key; and a mark on whichever AI row agent chat uses now.

**Status:** needs-triage (three options under "The fix"; option 1 is recommended)

**Found:** December 19, when the ten-minute check was rewritten for the services connected on the beta (commit `2ede013`; its step 7 in `docs/ship-checklist.md` says "The AI model card checks only `OPENAI_API_KEY`: agent chat runs through Vercel AI Gateway (`LLM_PROVIDER=gateway`), which this page does not show."), and when the card's text was corrected (commit `85e8931`). Both left the page as it was. Every line below was read on December 20, and the fault was reproduced on today's code (`09c5622`) with a throwaway test in a private copy. Re-checked by a second agent on December 20 (comment below): re-read the cited lines before acting.

**In the private beta:** yes. The beta's AI model runs through AI Gateway with `LLM_PROVIDER=gateway` and `AI_GATEWAY_API_KEY` (`docs/ship-checklist.md:23`), and `OPENAI_API_KEY` is set for the knowledge base's embeddings (`docs/ship-checklist.md:24`). The Connections page is where the owner checks the services (step 7 of the ten-minute check).

**The fault.**

1. **No row reads the gateway's key.** The page lists the services in the registry (`src/app/dashboard/connections/page.tsx:42-43`), and the registry has no entry for AI Gateway (`src/lib/integrations/registry.ts:24-103`). Agent chat chooses its provider from `LLM_PROVIDER` (`src/lib/llm/model.ts:21-22`) and, with `gateway`, refuses unless the gateway can sign in (`isGatewayReachable`, `model.ts:40-41`; `src/lib/agents/project-manager-chat-api.ts:134-139`). Agent memory's Observer and Reflector use the same provider (`src/lib/agents/agent-memory.ts:198`, through `toModelConfig`, `model.ts:44-45`).
2. **The "AI model (OpenAI)" card reads the key the embeddings use.** Its label is "AI model (OpenAI)" and it counts as connected when `OPENAI_API_KEY` is set (`registry.ts:96-102`). Its text says agent chat uses the key only when `LLM_PROVIDER` is `openai` (`:98-99`), but nothing on the page says which provider chat uses now. Its Test connection reads the embedding model with `OPENAI_API_KEY` (`src/lib/rag/openai-embedding-client.ts:216-248`, wired at `src/lib/integrations/connection-checks.ts:63`), so it passes whatever the gateway's key is.

What the probe showed (the page rendered as an operator, the way `src/app/dashboard/connections/page.test.ts` does):
- With the beta's settings (`LLM_PROVIDER=gateway`, `AI_GATEWAY_API_KEY` and `OPENAI_API_KEY` set to placeholders), the page names neither AI Gateway nor `AI_GATEWAY_API_KEY`. Its only AI card, "AI model (OpenAI)", reads "Connected" and offers Test connection.
- With the gateway's key removed, agent chat refuses every agent with "Agent chat is set to run through AI Gateway (LLM_PROVIDER=gateway), but the gateway can't sign in here. Set AI_GATEWAY_API_KEY, or run on Vercel where the deployment's OIDC token is used.", while the page still reads "Connected" for "AI model (OpenAI)" and names no missing variable.

Nothing on the page can tell a gateway key that works from one the gateway refuses.

**The fix.** Options for the owner:

1. **A row for AI Gateway, with a connection test, and a mark on the AI row chat uses (recommended).**
   - A registry entry such as "AI model (Vercel AI Gateway)": it runs agent chat, agent memory and the Project Manager evals when `LLM_PROVIDER` is `gateway`, and needs `AI_GATEWAY_API_KEY`. It must count as connected exactly when `isGatewayReachable` does (`model.ts:40-41`: the key, Vercel's OIDC token, or `VERCEL=1`), or the page and chat disagree again; the registry's own rule is "every required variable set" (`registry.ts:170-203`).
   - Its test reads the account's credit balance: `GET https://ai-gateway.vercel.sh/v1/credits` with `Authorization: Bearer` and the key (or the OIDC token), which is what `@ai-sdk/gateway`'s `getCredits()` sends (`node_modules/@ai-sdk/gateway/dist/index.mjs:661-683`, headers at `:2979-2987`). It answers the balance and the total used (`node_modules/@ai-sdk/gateway/dist/index.d.ts:72-77`) and sends no prompt. It joins `CONNECTION_TESTS` (`connection-checks.ts:55-64`), so the check route takes it unchanged; like the other tests, it takes an injected `fetch` and removes the key from anything shown (`connection-checks.ts:92-108`).
   - Both AI rows say whether agent chat and memory use them now, from `readLlmProvider`. Renaming "AI model (OpenAI)" to what it runs on the beta is the owner's choice; step 7 of the ten-minute check names it.

   What else changes: `vitest.setup.ts:17-34` removes every registry variable from the test process, so it would also remove `AI_GATEWAY_API_KEY`, which stays there today when the suite runs inside Vercel's build with the deployment's variables (`package.json:7`; the fetch guard at `vitest.setup.ts:47` still refuses every outside host). The page's count becomes 13 (`page.test.ts:53`), and the beta's reads "5 of 13 connected.".
2. **A line on the page, no row.** Under the heading, say which provider agent chat and memory use and whether it can sign in (`readLlmProvider`, `isGatewayReachable`). Small and with no new request, but it shows only that a key is set, not that the gateway accepts it.
3. **One "AI model" card that follows `LLM_PROVIDER`.** It would check whichever provider chat uses. The embeddings would then have no card while the gateway is chosen, though they still need `OPENAI_API_KEY` (`src/lib/rag/get-knowledge-base.ts:11-13`). Not recommended.

**How to prove it.**
- In `src/app/dashboard/connections/page.test.ts`: with `LLM_PROVIDER=gateway` and placeholder keys, a card for AI Gateway reads "Connected", offers Test connection and says agent chat uses it. Today: `expected '<main class="mx-auto flex min-h-scree…' to contain 'AI_GATEWAY_API_KEY'`. With the gateway's key missing, that card reads "Not connected" and names `AI_GATEWAY_API_KEY`. With `LLM_PROVIDER` unset, the OpenAI card is the one chat uses.
- In `src/lib/integrations/connection-checks.test.ts`, with a scripted `fetch`: the gateway's test sends one `GET` to `/v1/credits` with the key, a 200 answers "Connected", and a refusal answers a message without the key.
- In `src/lib/integrations/registry.test.ts`: the row counts as connected exactly when `isGatewayReachable` does, with the key alone, with only `VERCEL_OIDC_TOKEN`, with only `VERCEL=1`, and with none of them; "uses each variable name for one purpose only" (`registry.test.ts:122`) still passes.
- `src/lib/integrations/no-stand-ins.test.ts` still passes: the test is a real adapter that does nothing until its key is set (ADR-0010).
- On the hosted site, step 7 of the ten-minute check: the gateway's Test connection answers "Connected".

The probe and its output are in `/tmp/claude-0/s/001571369537/scratchpad/fu/t19-21/` (`probe-gateway.test.ts`), and the independent check's runs in `/tmp/claude-0/s/001571369537/scratchpad/fu/check19-21/`, while the session's scratch directory lasts.

**Not in this ticket.** Which models the beta runs. Spend or credit alerts for the gateway. Draft suggestions and synthetic agent runs, which read `OPENAI_API_KEY` directly (`src/lib/operator-pilot/draft-suggester.ts:41-42`, `src/lib/agent-runs/openai-bounded-generator.ts:15-16`) and stay off on Production (`docs/ship-checklist.md:24`).

## Comments

- December 20, independent check: the fault holds as written. Every cited line, both commits and `@ai-sdk/gateway` 3.0.255's `getCredits()` (a `GET` to the base URL's origin, `/v1/credits`; the default base URL is `https://ai-gateway.vercel.sh/v3/ai`, `index.mjs:2978`) were re-read, and every chat agent factory calls `requireAgentChatModel` before it builds an agent, as the evals do before a run. The probe was run again and fails as quoted; the page's only mention of `LLM_PROVIDER` is the OpenAI card's text. As a mutation, a registry entry for the gateway that needs `AI_GATEWAY_API_KEY` or `VERCEL_OIDC_TOKEN` made both probe cases pass and failed `page.test.ts` with `expected [ '<li', '<li', '<li', '<li', …(9) ] to have a length of 12 but got 13`, as the ticket says. That entry reads "Not connected" with only `VERCEL=1`, where `isGatewayReachable` is true (`readIntegration` reads only the names it lists, `registry.ts:170-203`), and a test of the key alone would not see it, so the registry proof now names the four cases.
