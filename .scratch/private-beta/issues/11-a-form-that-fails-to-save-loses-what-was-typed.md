# 11 — A form that fails to save loses what was typed

**What to build:** When a dashboard form that submits through a Server Action comes back with an error, the fields keep what the operator typed. Today seven forms clear some or all of their fields on every error.

**Status:** ready-for-agent (the pattern is the one React documents; no owner decision needed. Better error wording is a separate item, see below.)

**Found:** December 14, during the private-beta readiness work (browser smoke test). Already listed as a known limit in `docs/ship-checklist.md:152` and as later work at `docs/ship-checklist.md:165`.

**The fault.** React resets every uncontrolled field of a `<form action={fn}>` once the action finishes without throwing, and "returning a validation error instead of throwing also triggers this reset". In the installed React (19.2.8, as bundled by Next.js 15.5.29) the reset is requested at the start of every form action, whatever it returns (`node_modules/next/dist/compiled/react-dom/cjs/react-dom-client.development.js:8023-8040`, `requestFormReset$1` before `action(formData)`) (https://react.dev/reference/react-dom/components/form, Troubleshooting and "Preserving form values after an Action"). A field without a `defaultValue` becomes empty; a field with one goes back to it. Every form below passes the `useActionState` dispatcher to `action=`, its fields are uncontrolled, and the returned state holds only `{ error?: string }` (`src/app/dashboard/clients/actions.ts:11-13`, `src/app/dashboard/projects/[projectId]/actions.ts:24-38`), so nothing can feed the typed values back.

| Form | Fields after a returned error |
|---|---|
| Create client, `src/app/dashboard/clients/create-client-form.tsx:33-50` | Client name and Contact email empty |
| Create project, `src/app/dashboard/clients/[clientId]/create-project-form.tsx:32-72` | Name, Budget, Timeline start and end all empty |
| Add task, `src/app/dashboard/projects/[projectId]/create-task-form.tsx:29-49` | Title, Description, Assignee empty |
| Create artifact, `src/app/dashboard/projects/[projectId]/create-artifact-form.tsx:27-57` | Kind back to "Project brief" (`:29`); Title and Body empty |
| Record spend, `src/app/dashboard/projects/[projectId]/record-spend-form.tsx:31-41` | Amount empty |
| Bind GitHub repo, `src/app/dashboard/projects/[projectId]/bind-github-form.tsx:40-50` | Back to the stored repo or empty (`defaultValue={githubRepo ?? ""}`, `:44`), not what was typed |
| Queue client email, `src/app/dashboard/policy-gates/request-client-email-form.tsx:20-44` | To and Body empty; Subject back to "AgencyOS update" (`:33`) |

When it happens. The browser's `required`, `type` and `min` checks stop most empty or malformed input before the action runs, so the reset follows a server-side refusal:
- **400 "Invalid request"** from a schema rule the browser does not know, for example a Project whose Timeline end is before its start (`src/lib/projects/schemas.ts:10-13`); a repo name that fails `src/lib/projects/schemas.ts:33-40`; a name, Task title or artifact Title/Body of spaces only, which passes the browser's `required` but not the server's `trim().min(1)` (`src/lib/clients/schemas.ts:13`, `src/lib/tasks/schemas.ts:6`, `src/lib/project-artifacts/schemas.ts:16-17`); or a contact email such as `a@b`, which the browser's `type="email"` accepts and Zod 4's `.email()` refuses (`src/lib/clients/schemas.ts:14`; checked with the installed zod 4.6.7). Returned by `src/lib/clients/clients-api.ts:75-76`, `src/lib/projects/projects-api.ts:100,180,247`, `src/lib/tasks/tasks-api.ts:95-96`, `src/lib/project-artifacts/artifacts-api.ts:135-136`. The client email form also returns its own refusals before any store call (`src/app/dashboard/policy-gates/actions.ts:35-40`), for example a Subject of spaces only.
- **503 when the audit entry is not written** (`src/lib/clients/clients-api.ts:79-80`, `src/lib/projects/projects-api.ts:104,184,251`). The operator is told to try again, and must retype everything.
- **403/404** (signed out mid-form, Project gone).

A different path: an unexpected error (for example the database unreachable) is rethrown (`src/lib/clients/clients-api.ts:83`, `src/lib/tasks/tasks-api.ts:99`), so the action throws. `useActionState` rethrows it to the nearest error boundary (https://react.dev/reference/react/useActionState, "Handling errors"). There is no `error.tsx` under `src/app`, so Next.js's default error screen replaces the page and the form with it.

**In the private beta:** yes, for the one operator. Worst outcome: a long Task description, artifact Body or client email Body is lost after a 400 or 503 and has to be written again. No data is wrong or lost from the store.

Not affected (checked): forms that handle `onSubmit` with `preventDefault()` do not get the reset: `src/app/dashboard/clients/[clientId]/run-pipeline-form.tsx:22-23` and `src/app/dashboard/projects/[projectId]/create-design-review-form.tsx:18-19` (controlled inputs), `src/app/dashboard/operator-pilot/pilot-forms.tsx:51,145,195`. The Task board's "Move to" forms (`src/app/dashboard/projects/[projectId]/task-board.tsx:83-101`) have no fields.

**The fix.** The documented pattern (react.dev useActionState, "Displaying validation errors and preserving form values"):
1. In each action, on every non-success return, also return the submitted strings, for example `{ error, values: { name, contactEmail } }`. Plain strings, not the `FormData`, so the state stays a simple serialisable object. Extend the state types in `src/app/dashboard/clients/actions.ts:11-13`, `src/app/dashboard/clients/[clientId]/actions.ts:11-13` and `src/app/dashboard/projects/[projectId]/actions.ts:24-38`. The email form's state type is `PolicyGateActionState` in `src/app/dashboard/policy-gates/gate-display.ts:23-26`, which the approval buttons share (`src/app/dashboard/policy-gates/actions.ts:64-85`); give the email form its own state type (or an optional `values` the decision path never sets), and return the values on the early refusal at `actions.ts:38` as well as at `:59-61`. On success return `{}` (or `{ success }`) as today so the form clears.
2. In each form, set `defaultValue={state.values?.<field> ?? <today's default>}` on every field (for Bind GitHub: `state.values?.githubRepo ?? githubRepo ?? ""`; for the artifact Kind: `state.values?.kind ?? "brief"`).
3. Leave out the password-like or secret fields: there are none in these forms.

Create client and Create project redirect or clear on success, which stays as is.

**How to prove it.**
- Action tests (node, existing files): in `src/app/dashboard/clients/actions.test.ts`, `src/app/dashboard/clients/[clientId]/actions.test.ts`, `src/app/dashboard/projects/[projectId]/actions.test.ts` and `src/app/dashboard/policy-gates/actions.test.ts`, a refused submit (400 from a Timeline end before start; a 503 from a failing audit append) returns `values` equal to what was submitted. Fails today: the state has only `error`. Existing assertions that pin the refused state exactly with `toEqual({ error })` must be updated to include `values`: `src/app/dashboard/clients/actions.test.ts:76`, `src/app/dashboard/clients/[clientId]/actions.test.ts:93`, `src/app/dashboard/projects/[projectId]/actions.test.ts:189`, `src/app/dashboard/policy-gates/actions.test.ts:62,70`. (The first two test files are new and uncommitted in the working tree today; check their line numbers again before editing.)
- A server render cannot show a refused state as the forms stand: each form keeps its `initialState` inside the module and passes it to `useActionState`, so `renderToStaticMarkup` always renders the empty state. Either move the fields into a small component that takes `values` as a prop and render-test that (style of `src/app/dashboard/clients/[clientId]/durable-pipeline-form.test.ts`), or rely on the action tests and the browser check below. Recommended: the browser check; it tests the real reset.
- Browser: add a smoke check to `scripts/ui-check/smoke/checks.mjs` that submits Create project with Timeline end before start and asserts the error is shown and all four fields still hold what was filled.

**Not in this ticket.**
- Error text that names the field instead of "Invalid request" (`docs/ship-checklist.md:152`); separate item.
- An `error.tsx` for the dashboard so a thrown action shows an AgencyOS page; separate item. Even with one, a thrown action loses the form.
- The local demo sign-in form (`src/app/signin/page.tsx:38-71`) redirects on a wrong password and loses the email; it is off in the beta.

## Comments

- December 14, after this ticket was written: the Record spend and Bind GitHub actions now also return `invalid: true` when the value itself was refused (`src/app/dashboard/projects/[projectId]/actions.ts`), and their forms mark the field invalid only then. The design review form on the Project page now keeps what was typed and names a dropped connection or an error page (`create-design-review-form.tsx`). Neither changes the fault above: the other forms still lose what was typed.
