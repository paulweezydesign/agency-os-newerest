# Agent evals run in a sandbox, scored with Mastra

Status: accepted on 2026-12-18 by the owner, who chose the sandbox over a test account in the live database or running evals only in CircleCI.

## Decision

1. **The Evals page runs test chats in a throwaway sandbox.** Each scenario builds its own in-memory AgencyOS (Clients, Projects, briefs, Tasks, action log, a fake GitHub) and runs the real Project Manager agent, tools and model against it. An eval chat can never read or change real records, open a pull request or send anything.
2. **This is the one exception to [ADR-0010](0010-real-integrations-no-stand-ins.md)'s "no stand-in at runtime".** Only files in `src/lib/evals/` may import `src/testing/evals/`. `src/lib/integrations/no-stand-ins.test.ts` enforces that, and still flags every other runtime import of a fake, a `testing/` module or an in-memory repository.
3. **Checks are Mastra scorers.** Each hard check (`src/testing/evals/pm/checks.ts`) runs as a `createScorer` code scorer scoring 1 or 0 with its detail as the reason. Teammate tone is a model-graded Mastra scorer, reported beside the checks and never failing a run.
4. **Scores live in Mastra's own storage.** Runs are saved through `@mastra/mongodb`'s scores domain (`mastra_scorers`) in the app's database: one row per check and tone grade, source `TEST`, tenant in `organizationId`, plus one `pm-eval-suite` row per run with the whole report. Nothing new is invented for storage.

## Why not runEvals

Mastra's `runEvals` sends multi-turn cases on one memory thread. The Project Manager chat has no Mastra memory: the browser sends earlier turns with each message. The harness plays turns the same way the chat does, so the evals test what the operator gets, and runs Mastra scorers over the finished conversation.

## Consequences

- A run costs about 13 chats plus 13 tone grades on the chat's model (`MASTRA_MODEL`, default `openai/gpt-4o-mini`).
- `npm run eval:pm` runs the same scenarios from a terminal, three trials each.
- When agents get Mastra memory, live chats can be scored by the same scorers (source `LIVE`), which is the path to agents correcting themselves.
