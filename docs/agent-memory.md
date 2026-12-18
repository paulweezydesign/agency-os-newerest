---
title: "Agent memory"
---

The chat agents (the Project Manager, the nine seed teammates and spawned teammates) keep [Mastra's observational memory](https://mastra.ai/docs/memory/observational-memory), so they remember what an operator told them, what they did and how it went, from one chat to the next.

## How it works

- **One thread per operator per agent.** Each operator's chat with one agent is one long-running Mastra thread, `agent-chat:<tenantId>:<userId>:<agent>`, under the resource `operator:<tenantId>:<userId>`. The Project Manager and the Design teammate keep separate threads, and two operators never share one.
- **Stored in MongoDB**, in the app's own database, through `@mastra/mongodb` (`mastra_threads`, `mastra_messages` and the observational memory collection).
- **Observer and Reflector.** Once a thread holds 20,000 tokens of messages that have not been observed yet, Mastra's Observer condenses them into dated observations ("operator wants design reviews every Friday", "assigned the landing page Task to Frontend"). When the observations themselves grow past 40,000 tokens, the Reflector condenses them again. Each later reply is written with the observations in front of the agent, followed by the recent messages.
- **In the request, not in the background.** Background buffering is off (`bufferTokens: false`): Vercel can stop a function once its reply is sent, so the Observer and Reflector run inside the chat request that crosses the threshold. That reply is slower, about once per 20,000 tokens of chat.
- **The browser sends only the new message** to an agent with memory; its earlier turns come from MongoDB. Mastra warns that sending the history as well duplicates turns. Without memory, the browser's last 20 turns go along as before.

## Settings

| Variable | What it does | Default |
| --- | --- | --- |
| `AGENCYOS_AGENT_MEMORY` | `off` turns memory off; chat then works from the browser's history alone | On wherever `MONGODB_URI` is set |
| `AGENCYOS_AGENT_MEMORY_MODEL` | The model the Observer and Reflector call, as `provider/model` | `openai/gpt-5-mini`, through the same provider as chat (`OPENAI_API_KEY`, or Vercel AI Gateway with `LLM_PROVIDER=gateway`) |

If MongoDB cannot be reached when an agent is built (the store connects and makes its indexes then), the agent answers without memory from the browser's history, logs `[agents] agent memory unavailable: <error class>`, and tries memory again on the next message.

If the Observer or Reflector call fails, Mastra stops the turn with an empty reply, and would on every later turn of that thread. AgencyOS answers the turn again from the thread's last 20 messages without observing, and logs `[agents] <agent> memory observation failed; answered from recent messages`. A wrong `AGENCYOS_AGENT_MEMORY_MODEL`, or a key without access to the model, shows up as that line on every message. Mastra retries an Observer call that failed with a network error or a 408, 429 or 5xx status for up to about 4 minutes before giving up, so during an OpenAI outage a reply can wait that long.

Mastra's own logging is off for memory, the Observer and the Reflector, as for the agents: a provider's error can carry the prompt.

## Known limits

- **Editing or retrying an earlier message** in the chat panel does not rewind the agent's memory: the stored thread keeps the first attempt, and the edit arrives as a new turn.
- **The chat panel starts empty after a reload**, although the agent remembers. Showing the stored thread in the panel is chat work, not memory work.
- **Only chat is remembered.** Bounded agent runs (Task to brief), the operator pilot's draft suggestions and the client pipeline do not use memory.
- **Observations are per thread.** Mastra's resource scope, which would share observations across an operator's agents, is deprecated, so the Project Manager does not see what an operator told the Design teammate.
