# 24 — Follow-ups from package 21's review

**What to build:** Two small gaps package 21's independent review found outside that package's files.

**Blocked by:** 21 (committed)

**Status:** done (pull request #39, merged December 12)

**Owns:** `src/app/dashboard/projects/[projectId]/actions.ts` (only `sendSowAction`), `src/app/dashboard/projects/[projectId]/send-sow-button.tsx`, a new test beside them; `src/lib/agent-runs/mongoose-agent-run-repository.ts` and `src/lib/client-pipeline/workflow-service.ts` (only where they await `model.init()`) and their tests. Do not edit docs: list any doc change under `outside_ownership`.

1. **A refused SOW send is silent.** Since package 21, requesting a SOW send is refused when the Project's Client has no usable contact email (`handleSendSow` answers 400 with the reason), but `sendSowAction` ignores what `handleSendSow` returns and the button shows nothing. Return the outcome from the action and show it next to the button: the refusal's message when it fails, and a short confirmation that the send is waiting for approval when it succeeds. Follow the pattern of the other server actions and their tests in this repository (for example `src/app/dashboard/policy-gates/actions.ts` and `actions.test.ts`).
2. **Two stores still await the cached index build.** `src/lib/agent-runs/mongoose-agent-run-repository.ts` and `src/lib/client-pipeline/workflow-service.ts` still `await model.init()`, which Mongoose caches for the life of the process, a rejected one included. Use `ensureModelIndexes` from `src/lib/db/ensure-model-indexes.ts` (package 21) instead, so a failed index build is retried on the next call. Behaviour when the build succeeds must not change: these paths carry the bounded agent runs and the durable client pipeline, whose restart tests must keep passing.

- [ ] Item 1 has a test that fails without the fix; item 2 has a unit test with a stub model, or a reason why the existing tests already pin it
- [ ] `npx tsc --noEmit --incremental false` and `npx eslint` on the owned files pass, and the tests you touched pass. The local MongoDB is stopped, so the opt-in database suites cannot run here: CI runs them on every push. Say which ones you could not run.
