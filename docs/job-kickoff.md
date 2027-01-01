---
title: "One-step job kickoff"
---

An operator types one description of the work on a Project page and presses **Start job**. AgencyOS then runs the kickoff on its own:

1. The Tech Lead drafts the Project brief, saved as the Project's brief artifact.
2. The Project Manager drafts the SOW from that brief, saved as the Project's SOW artifact.

   Both drafts start from the [Client notes](agent-memory.md#shared-client-notes) of the operator who started the Job, for the Project's Client only: preferences, decisions, contacts and constraints that operator told any agent in chat. The Client is matched by name, ignoring case, spacing and punctuation, never by a near name. Where the job description and a note disagree, the drafts follow the description and list the difference as an open question. With memory off, no notes for that Client, or notes that can't be read (the log gets `[jobs] client notes unavailable: <error class>`), the drafts start from the description alone.
3. The Job waits for an operator to press **Approve SOW** or **Deny** on the Job's card. Waiting costs nothing and survives redeploys.
4. On approval, the Project Manager plans up to 12 Tasks from the SOW and creates them on the Project, assigned to seed teammates where it names one. The saved plan groups Tasks into phases and gives each a stable id, dependency ids, and acceptance criteria. Invalid or duplicate plan entries are discarded, dependencies must reference other Tasks in the saved plan, and cyclic Tasks are excluded before anything is created.

A **Job** is one kickoff run for a Project (see [CONTEXT.md](https://github.com/paulweezydesign/agency-os-newerest/blob/main/CONTEXT.md)). Its record in MongoDB (`jobs` collection) is what the dashboard reads; the workflow only decides the order.

## What the SOW approval is, and isn't

Approving the SOW here is an internal operator decision about this Job: it lets the kickoff go on to create Tasks. It sends nothing to the Client. Sending the SOW to the Client is still its own policy gate (`sow_send`), unchanged.

## Switching it on

| Variable | Where | What it does |
| --- | --- | --- |
| `AGENCYOS_JOB_KICKOFF_ENABLED=true` | Vercel, per environment | Shows the kickoff on Project pages and opens its API. Off, every job route answers 404. |
| `MONGODB_URI` | Vercel, per environment | Where Jobs, artifacts and Tasks are stored. |
| `OPENAI_API_KEY`, or `LLM_PROVIDER=gateway` | Vercel, per environment | The model the Tech Lead and Project Manager write with. With the gateway, Vercel signs in by itself; locally set `AI_GATEWAY_API_KEY`. |
| `MASTRA_MODEL_TECH_LEAD`, `MASTRA_MODEL_PROJECT_MANAGER` | Optional | A different model for either agent, as `provider/model`. |

The kickoff runs on Vercel Workflow (`workflow` package, wrapped in `next.config.ts` with `withWorkflow`). Workflow steps and AI Gateway calls are billed by Vercel by use, so keep the switch off in any environment where that hasn't been agreed.

## Retries and repeats

- Each step retries on its own. A missing Job or Project, or a Job in the wrong state, stops the run instead and marks the Job failed with a plain message.
- Pressing **Start job** twice with the same form sends the same request key, so it starts one Job.
- The Task plan is saved on the Job before any Task is made, and a Task the Project already has with the same title is reused, so a retried step never doubles Tasks.
- A decision is sent to the workflow once. If the workflow says it wasn't waiting, the Job goes back to waiting so the operator can try again, unless the workflow has already moved it on. Any other error may mean the decision landed, so the decision is kept and logged with a warning rather than rolled back or sent again.
- One small gap remains: if a step crashes after saving the brief or SOW artifact but before recording its id on the Job, the retry drafts that artifact again. The Job then points at the second one. An artifact whose audit entry cannot be written is not such a crash: the step records the artifact on the Job and the kickoff goes on, and a `[project-artifacts]` line in the function log names the artifact.

## Who can resume a waiting job

The kickoff waits on a `createHook` hook. Its token is built from the job id, so it is easy to guess, and it is not a secret. That is fine because only one route resumes it: `POST /api/jobs/[jobId]/decision`, which checks operator access and the job's tenant before it calls `resumeHook`.

`withWorkflow` in `next.config.ts` also serves Workflow's own routes under `/.well-known/workflow/v1/`. They are generated when the config loads, gitignored, and left out of the access inventory. The public webhook route there only resumes hooks made with `createWebhook`, so it cannot approve or deny a job.

## Where the code is

- `src/workflows/kickoff-job.ts`: the order. `src/workflows/kickoff-job-steps.ts`: the steps.
- `src/lib/jobs/`: the Job record, kickoff service, Mastra writer and API.
- `src/app/api/projects/[projectId]/jobs`, `src/app/api/jobs/[jobId]` and `.../decision`: the routes. Access rules are in [Private-beta authentication](private-beta-auth.md).
- `src/app/dashboard/projects/[projectId]/job-kickoff.tsx`: the form and Job cards.
