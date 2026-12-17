# 06 — Every dashboard Server Action connects to the database before it checks the caller

**What to build:** Make each dashboard Server Action refuse a caller who is not an operator before it calls any `get*Service()`, the way the API routes already do.

**Status:** resolved (December 15: every dashboard Server Action refuses a caller who is not an operator before it opens storage)

**Found:** December 14, during the private-beta readiness work (access-before-storage check).

**The fault.** Each action reads the session with `auth()` (no storage: the session is a signed cookie), then calls a `get*Service()` that runs `connectMongo()` (`src/lib/db/mongodb.ts:9-23`), and only then hands the session to the handler, whose first step is the operator check. The handler refuses before any read or write, so a refused caller reads and writes nothing. But the server opens (or waits on) a database connection first.

Order in each exported action, as the files stand in the working tree today (`src/app/dashboard/clients/actions.ts`, `src/app/dashboard/clients/[clientId]/actions.ts` and `src/app/dashboard/projects/[projectId]/actions.ts` have uncommitted edits that add a correlation id; they do not change the order):

| Action | Session read | Storage opened | Access checked |
| --- | --- | --- | --- |
| `createClientAction` | `src/app/dashboard/clients/actions.ts:19` | `:20` `getClientService()` (`src/lib/clients/get-client-service.ts:7`) | `src/lib/clients/clients-api.ts:49` |
| `createProjectAction` | `src/app/dashboard/clients/[clientId]/actions.ts:20` | `:21` `getProjectService()` (`src/lib/projects/get-project-service.ts:10-11`) | `src/lib/projects/projects-api.ts:78` |
| `requestClientEmailGateAction` | `src/app/dashboard/policy-gates/actions.ts:28` | `:42` `getPolicyGateService()` (`src/lib/policy-gates/get-policy-gate-service.ts:18`), after a payload check at `:36` that touches no storage | `src/lib/policy-gates/policy-gates-api.ts:108` |
| `decidePolicyGateAction` | `src/app/dashboard/policy-gates/actions.ts:68` | `:69` `getPolicyGateService()` | `policy-gates-api.ts:152` |
| `createTaskAction` | `src/app/dashboard/projects/[projectId]/actions.ts:50` | `:51` `getTaskService()` (`src/lib/tasks/get-task-service.ts:16`) | `src/lib/tasks/tasks-api.ts:74` |
| `updateTaskStatusAction` | `:83` | `:84` `getTaskService()` | `tasks-api.ts:131` |
| `recordProjectSpendAction` | `:105` | `:106` `getProjectService()` | `projects-api.ts:158` |
| `bindGithubRepoAction` | `:133` | `:134` `getProjectService()` | `projects-api.ts:225` |
| `createArtifactAction` | `:179`, after a kind check at `:174` | `:180` `getArtifactService()` (`src/lib/project-artifacts/get-artifact-service.ts:15`) | `src/lib/project-artifacts/artifacts-api.ts:97` |
| `sendSowAction` | `:208` | `:209` `getArtifactService()` | `artifacts-api.ts:155` |

The other three `"use server"` functions in `src/app` open no storage: the sign-out actions in `src/app/dashboard/page.tsx:87-92` and `src/app/(portal)/layout.tsx:19-24`, and the demo sign-in form in `src/app/signin/page.tsx:38-52`.

The API routes for the same writes check first: for example `src/app/api/clients/route.ts:23-28` calls `getApiSessionAccessError` before `getClientService()`. That change was made for routes only (`.scratch/api-auth-before-storage/spec.md`), after an anonymous `GET /api/clients` with the database down took 30.8 seconds to fail with 500 instead of answering 401. `docs/private-beta-auth.md` ("Server Actions") records the difference for actions.

**Who can reach it.** A Server Action is a public POST endpoint. But in this app every action's page is under `/dashboard`, and the page guard runs on every method there (`src/middleware.ts:52`) and redirects a caller who is not an operator before the action runs (`src/middleware.ts:27-36`). A request for an action sent to a page that does not hold it is forwarded by Next.js over HTTP to a page that does (`node_modules/next/dist/server/app-render/action-handler.js:459-468`, `117-155`; the build's `.next/server/server-reference-manifest.json`, from December 10, lists only `/dashboard/...` pages for the eight actions it contains; it predates `createClientAction` and `createProjectAction`, whose only callers are forms under `/dashboard/clients` (`src/app/dashboard/clients/create-client-form.tsx`, `src/app/dashboard/clients/[clientId]/create-project-form.tsx`)), so it meets the same guard. So today the ordering matters only if the guard is bypassed or its matcher changes.

In the private beta: not reachable by a signed-out caller as far as the code shows; defence in depth. Worst outcome if the guard were bypassed: a signed-out caller makes the server connect to MongoDB, and during an outage can hold a request for the driver's timeout and tell from "Unauthorized" versus a server error whether the database is up. Nothing is read or written.

**The fix.** In each action above, right after `const session = toAuthSession(await auth());`, add:
```ts
const accessError = getApiSessionAccessError(session);
if (accessError) return { error: accessError.body.error };
```
(`src/lib/auth/api-session-access.ts:16`, policy `"operator"`). For `updateTaskStatusAction`, which returns `void`, return early without calling the service. Keep the handler's own check. Files: `src/app/dashboard/clients/actions.ts`, `src/app/dashboard/clients/[clientId]/actions.ts`, `src/app/dashboard/policy-gates/actions.ts`, `src/app/dashboard/projects/[projectId]/actions.ts`. Coordinate with the in-progress edits to three of them.

**How to prove it.** In `src/app/dashboard/server-actions.access.test.ts`, the service getters are mocked (`:25-29`) to return a stub, so the existing test checks only that no service method is called. Change the mocks to `vi.fn()` getters and assert, for each of the ten actions and each refused session the file already loops over (`:95-109`: anonymous, no tenant, Client, unknown role), that no `get*Service` mock was called and the action returns `{ error: "Unauthorized" }` or `{ error: "Forbidden" }`. Fails today for all ten. The admin and agent-operator cases (`:110`) must still pass unchanged.

**Not in this ticket.** Pages: `src/app/dashboard/page.tsx:28-32` already redirects before `connectMongo()`. Webhook routes that open storage before checking the signature (noted as a follow-up in `.scratch/api-auth-before-storage/spec.md`). The portal handlers (ticket 07).

## Comments

- December 15: each of the ten dashboard Server Actions now calls `getApiSessionAccessError(session)` right after reading the session and returns `{ error: "Unauthorized" }` or `{ error: "Forbidden" }` before any `get*Service()` (`updateTaskStatusAction` returns nothing). The handlers keep their own check, and the actor, correlation id and `invalid: true` behaviour is unchanged. Differences from the ticket: line numbers moved with pull request #48, and in `requestClientEmailGateAction` the access check now also runs before the email payload check, so a refused caller gets the refusal rather than a payload message. The three inline actions in pages open no storage and are unchanged. Pinned by `src/app/dashboard/server-actions.access.test.ts` ("refuses … before it opens storage"): the five service getters are `vi.fn()` mocks, and for each refused session no getter is called and the action returns exactly the refusal; it failed 48 of 48 refused cases before the fix.
- December 15 (independent check): two of the fix's claims were not pinned, and a mutation that broke each still passed: a refused `updateTaskStatusAction` that still called `revalidatePath`, and a `requestClientEmailGateAction` that checked the email before the caller. `src/app/dashboard/server-actions.access.test.ts` now also checks that a refused caller triggers no `revalidatePath` or `redirect`, and gives each refused session an unsendable email ("requestClientEmailGateAction with an email that could never be sent"): it gets the refusal, not the email's fault. Both mutations now fail; the file fails 52 of 76 against the unfixed actions.
