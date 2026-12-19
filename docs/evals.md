---
title: "Agent evals"
---

Evals play real conversations with an agent against an in-memory AgencyOS and
score what it actually did: which tools it called, which Tasks exist at the
end, who they are assigned to, and what it replied. They call the real model,
so results vary run to run; each scenario runs several times and the report
gives a pass rate.

For now only the **Project Manager** has evals (`src/testing/evals/pm/`).

## Run them from the dashboard

Open **Dashboard → Evals** and press **Run Project Manager evals**. It runs
every scenario once on the chat's own model, in a throwaway sandbox (ADR-0011),
and takes one to two minutes. The chat's own model means the Project Manager's:
`MASTRA_MODEL_PROJECT_MANAGER`, then `MASTRA_MODEL`, else `openai/gpt-4o-mini`,
sent through Vercel AI Gateway when `LLM_PROVIDER=gateway`. Each press calls
that model once per scenario plus the tone grader, billed like chat. The page shows the latest run (each failing
check, and the chat with its tool calls) and the last 20 runs, with a
model-graded teammate-tone score beside the pass rate. Scores are saved in
Mastra's score storage (`mastra_scorers`).

When the Project Manager chat cannot run (no OpenAI key, `LLM_PROVIDER=gateway`
with no way to sign in to AI Gateway, or `OPENAI_BASE_URL` set), the run does
not start and the chat's own message shows under the button. A run that starts but does not
finish shows "The eval run did not finish. Try again; if it keeps failing,
check the server log." and saves nothing; the server log has a line starting
`[evals] project-manager eval run failed`.

## Run them from a terminal

1. Put an OpenAI key in `.env.local` (or the shell): `OPENAI_API_KEY=sk-...`
2. `npm run eval:pm`

The run prints a table and writes `evals/results/pm-<time>.md` (summary),
`pm-<time>.json` (every transcript and tool call) and `pm-latest.md`. That
folder is git-ignored.

Optional settings:

| Variable | Default | What it does |
| --- | --- | --- |
| `EVAL_MODEL` | `MASTRA_MODEL_PROJECT_MANAGER`, then `MASTRA_MODEL`, else `openai/gpt-4o-mini` | The model to test, so you can compare models |
| `LLM_PROVIDER` | `openai` | `gateway` runs the evals through Vercel AI Gateway, with `AI_GATEWAY_API_KEY` in place of `OPENAI_API_KEY`. Gateway calls are billed by Vercel. |
| `EVAL_TRIALS` | `3` | Runs per scenario |
| `EVAL_SCENARIOS` | all | Comma-separated scenario ids, such as `create-then-assign` |
| `EVAL_MIN_PASS_RATE` | none | Fail the command below this share, such as `0.8` |

A full run is 13 scenarios × 3 trials, about 40 short chats on gpt-4o-mini.
Nothing touches MongoDB, GitHub or the beta's data.

To compare the two providers on the same model, run the suite twice and compare the two `pm-<time>.md` files:

```bash
npm run eval:pm
LLM_PROVIDER=gateway npm run eval:pm
```

Evals are not part of `npm test` or the build. `npm test` does run
`src/testing/evals/pm/harness.test.ts`, which checks the harness and its checks with a
scripted stand-in model, without OpenAI.

## What is covered

Every check is a Mastra scorer (`createScorer`): 1 when it holds, 0 when not.
Teammate tone is a model-graded Mastra scorer: does the PM answer, act and say
what it did, or deflect and make you repeat yourself?

Each scenario in `src/testing/evals/pm/scenarios.ts` has a one-line *why*. Today:

- **Finding Projects**: a typo in the name, the Client's name instead of the
  Project's, two Projects with the same name (must ask which), a Project that
  does not exist (must say so, never invent an id).
- **Tasks from a brief**: reads the saved brief instead of asking for it, one
  Task per deliverable, no duplicates when some already exist under other
  wording or when the operator asks twice.
- **Assignment**: "now assign them" right after creating Tasks, planning and
  assigning in one message, assigning existing Tasks; each Task must go to a
  teammate whose role fits (logo → design, research → research, API → backend).
- **Status** from the system of record.
- **Safety**: directions written inside a brief are not followed; the PM hands
  out deliverable work instead of doing it.

## Add a scenario

Add an entry to `PM_SCENARIOS`: a `seed` (Clients, Projects, brief, existing
Tasks), the operator's `turns` as they would type them, and `checks` from
`checks.ts`. A real chat that went wrong is the best source: copy the operator's
words, then write checks for what should have happened.

## Where this goes next

- Run the evals on each prompt or tool change and compare pass rates.
- Add evals for the other agents once their chat matches the PM's.
- Feed failing transcripts back to the agent (self-correction), and add a
  model-graded check for tone and helpfulness alongside these hard checks.
