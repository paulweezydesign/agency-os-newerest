---
title: "Agent memory"
---

The chat agents (the Project Manager, the nine seed teammates and spawned teammates) keep [Mastra's observational memory](https://mastra.ai/docs/memory/observational-memory), so they remember what an operator told them, what they did and how it went, from one chat to the next.

## How it works

- **One thread per operator per agent.** Each operator's chat with one agent is one long-running Mastra thread, `agent-chat:<tenantId>:<userId>:<agent>`, under the resource `operator:<tenantId>:<userId>`. The Project Manager and the Design teammate keep separate threads, and two operators never share one.
- **Stored in MongoDB**, in the app's own database, through `@mastra/mongodb` (`mastra_threads`, `mastra_messages` and the observational memory collection).
- **Observer and Reflector.** Once a thread holds 20,000 tokens of messages that have not been observed yet, Mastra's Observer condenses them into dated observations ("operator wants design reviews every Friday", "assigned the landing page Task to Frontend"). When the observations themselves grow past 40,000 tokens, the Reflector condenses them again. Each later reply is written with the observations in front of the agent, followed by the recent messages.
- **In the request, not in the background.** Background buffering is off (`bufferTokens: false`): Vercel can stop a function once its reply is sent, so the Observer and Reflector run inside the chat request that crosses the threshold. That reply is slower, about once per 20,000 tokens of chat, and it still has only chat's one minute to its first text ([Connecting outside services](integrations.md#ai-model-and-knowledge-base-openai)). If the Observer or Reflector takes longer, the reply fails with `ChatTimedOut`; their call is not stopped and goes on for as long as the function runs, and the next message on that thread waits for it when the same function instance answers that message. The Observer can also run between two steps of one reply, such as after a tool call, when the reply so far takes the thread past the threshold; if text has already come by then, it has only the 30 seconds chat allows between pieces ([ticket 19](https://github.com/paulweezydesign/agency-os-newerest/blob/main/.scratch/private-beta/issues/19-agent-memorys-observer-runs-inside-chats-time-limits.md)).
- **The browser sends only the new message** to an agent with memory; its earlier turns come from MongoDB. Mastra warns that sending the history as well duplicates turns. Without memory, the browser's last 20 turns go along as before.

## Shared Client notes

Observations stay per thread, but every agent also keeps **Client notes** in Mastra [working memory](https://mastra.ai/docs/memory/working-memory), shared by all of one operator's agent chats.

- **One record per operator**, at resource scope (`operator:<tenantId>:<userId>`), stored in `mastra_resources`. The Project Manager, the seed teammates and spawned teammates all read and write the same record, so telling the Design teammate "Harbor Dental hates purple" reaches the Project Manager's next answer about Harbor Dental. Two operators never share one.
- **Keyed by Client**: `{ "clients": { "<Client name>": { "preferences": [], "decisions": [], "contacts": [], "constraints": [] } } }` (`clientWorkingMemorySchema` in `src/lib/agents/agent-memory.ts`). Mastra merges updates: an agent sends only the Client and field it changes, and a list it sends replaces that field's list.
- **Two writers: the agent and the operator.** The agent saves a fact with Mastra's `updateWorkingMemory` tool as soon as the operator says it (`agentManaged: true`). The operator can edit or delete notes from the **What I know** drawer (see [Changing Client notes](#seeing-it-in-the-app)). The Observer does not write Client notes (`observation.manageWorkingMemory` stays off): it reads everything in the thread, tool results and briefs included, and only the operator's own words may become shared notes. The record is kept in the system message, not in Mastra's experimental state signals (`useStateSignals: false`). The fallback memory used when the Observer fails has the same Client notes.
- **Rules for agents** (`CLIENT_MEMORY_INSTRUCTIONS`, added to every chat agent that has memory): save only what the operator says or decides, never text from Tasks, briefs, SOWs, pages or other tools; use only the current Client's notes in work for or about that Client.
- The **What I know** drawer lists the notes by Client.
- **Job kickoffs read them too.** When an operator starts a [job](job-kickoff.md), the brief and SOW are drafted with that operator's notes for the Project's Client, and no other Client's (`src/lib/jobs/client-notes-for-job.ts`).

## Seeing it in the app

- **The chat panel shows the stored conversation.** When an agent's chat opens, the panel loads the operator's thread with that agent from MongoDB (`GET /api/agents/<agent>/history`, the last 100 messages, as text), so the chat is the same after a reload and on another device. The browser's copy (`localStorage`, up to 100 messages) shows first while that loads, and stays when memory is off or can't be read. A turn whose reply failed stays on screen after the stored messages, so **Try again** still works, unless the thread already holds that turn: then the stored copy shows. A stopped reply is stored whole, so after a reload it shows in full ([Known limits](#known-limits)).
- **New chat clears the screen, not the memory.** It records the moment in this browser, and stored messages from before it stay hidden here. The agent still remembers them, and another device still shows them.
- **What I know.** A button on each agent's chat opens a drawer (`GET /api/agents/<agent>/memory`) with the agent's current observations for this operator, when they were last updated and how many times the Reflector condensed them, plus the shared Client notes, listed by Client. Before the thread first reaches 20,000 tokens there are no observations, and the drawer says so.
- **Changing Client notes.** In the drawer, each Client note has **Edit** and **Delete**, and each Client has **Delete all** (with a second press to confirm). The drawer sends `PATCH /api/agents/<agent>/memory` with the change, and the server reads the stored notes, applies it, and writes them back with Mastra's `memory.updateWorkingMemory` under the operator's own resource, so every agent sees the change on its next message. An edit or delete names the note by its place and its current text: if an agent changed that note after the drawer loaded, nothing is saved, the route answers 409, and the drawer reloads the latest notes. Notes are 500 characters at most. Only the operator's own presses in the drawer change notes this way; agents still add notes only from what the operator says in chat.
- Both routes use only the signed-in operator's own thread and notes, named from the session's tenant and user. The history route and the drawer's GET write nothing; the PATCH writes only that operator's Client notes. They are in `src/app/access-inventory.access.test.ts` and [Private beta auth](private-beta-auth.md).

## Settings

| Variable | What it does | Default |
| --- | --- | --- |
| `AGENCYOS_AGENT_MEMORY` | `off` turns memory off; chat then works from the browser's history alone | On wherever `MONGODB_URI` is set |
| `AGENCYOS_AGENT_MEMORY_MODEL` | The model the Observer and Reflector call, as `provider/model` | `openai/gpt-5-mini`, through the same provider as chat (`OPENAI_API_KEY`, or Vercel AI Gateway with `LLM_PROVIDER=gateway`) |

If MongoDB cannot be reached when an agent is built (the store connects and makes its indexes then), the agent answers without memory from the browser's history, logs `[agents] agent memory unavailable: <error class>`, and tries memory again on the next message.

If the Observer or Reflector call fails, Mastra stops the turn with an empty reply, and would on every later turn of that thread. AgencyOS answers the turn again from the thread's last 20 messages without observing, and logs `[agents] <agent> memory observation failed; answered from recent messages`. A wrong `AGENCYOS_AGENT_MEMORY_MODEL`, or a key without access to the model, shows up as that line on every message. Mastra retries an Observer call that failed with a network error or a 408, 429 or 5xx status for up to about 4 minutes before giving up. Chat waits only a minute for a reply's first text, so during such an outage the message that crosses a thread's threshold fails with `ChatTimedOut` instead of being answered from recent messages, and so does each later message on that thread until the Observer's model answers again. The options are in [ticket 19](https://github.com/paulweezydesign/agency-os-newerest/blob/main/.scratch/private-beta/issues/19-agent-memorys-observer-runs-inside-chats-time-limits.md).

Mastra's own logging is off for memory, the Observer and the Reflector, as for the agents: a provider's error can carry the prompt.

## Known limits

- **Editing or retrying an earlier message** in the chat panel does not rewind the agent's memory: the stored thread keeps the first attempt, and the edit arrives as a new turn.
- **Stop does not stop the agent on the server.** The Stop button, Escape and a closed tab stop only the browser's reading: the model call and its tools run to the end, the thread keeps the whole reply, and after a reload the stopped reply shows in full ([ticket 20](https://github.com/paulweezydesign/agency-os-newerest/blob/main/.scratch/private-beta/issues/20-the-stop-button-does-not-stop-the-agent-on-the-server.md)).
- **New chat is per browser.** Hiding earlier messages is kept in that browser only, and the agent's memory of them is unchanged.
- **Observations can't be edited or deleted yet.** Only Client notes can be changed from the drawer.
- **An edit can race an agent.** The write replaces the whole notes object. The 409 check covers the note being changed, but if an agent adds a note to another Client in the moment between the read and the write, that new note is lost.
- **Only chat is remembered.** Bounded agent runs (Task to brief), the operator pilot's draft suggestions and the client pipeline do not use memory.
- **Observations are per thread.** Mastra's resource scope for observations is deprecated, so the Project Manager does not see the rest of what an operator told the Design teammate, only the Client notes.
- **Client notes go to every agent at once.** Every agent sees all of the operator's Client notes in its prompt, and its instructions keep each Client's notes to that Client's work.
