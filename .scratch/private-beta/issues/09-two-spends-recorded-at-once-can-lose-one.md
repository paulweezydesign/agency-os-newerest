# 09 — Two spends recorded at once can lose one

**What to build:** Add a spend to a Project with one atomic database increment instead of reading the spend and writing back the sum. The undo that runs when the audit entry cannot be written must also take back only its own amount.

**Status:** done (December 17: spend is added with one atomic increment, and the undo takes back only its own amount)

**Found:** December 14, during the private-beta readiness work (audit entries, money and logs check).

**The fault.**
- `recordSpend` reads the Project (`src/lib/projects/project-service.ts:117`), keeps `previousSpend = project.spend` (`:123`), and writes `previousSpend + amount` as the new spend (`:124-128`). The MongoDB write sets the field to that number: `findOneAndUpdate({ _id, tenantId }, { spend }, { new: true })` (`src/lib/projects/mongoose-project-repository.ts:55-66`). The in-memory repository does the same (`src/lib/projects/project-repository.ts:77-88`).
- Two calls for the same Project that both read before either writes both write `old + own amount`. The second write overwrites the first. One spend is lost, with no error.
- Both calls then append a `projects.recordSpend` audit entry whose output is their own `updated` Project (`project-service.ts:135-145`), so the audit log shows two spends recorded while the stored total holds only one.
- Budget alerts are judged on the returned total (`project-service.ts:149-163`), so a lost amount can keep the 80, 100 or 120 percent alert (`src/lib/projects/budget-guardrails.ts:1`, `:23-27`) from ever being raised.
- **The undo makes it worse.** When the audit entry cannot be written, the undo puts back the spend read at the start: `updateSpendByTenantAndId(tenantId, projectId, previousSpend)` (`project-service.ts:146`, run by `src/lib/agent-action-logs/write-entry.ts:72-73`). If another spend landed between this write and the undo, the undo erases that spend too, although its request succeeded and its audit entry was written.

**Reachable with one operator?** Yes, but not by a double click in one tab. The dashboard form disables its button while pending (`src/app/dashboard/projects/[projectId]/record-spend-form.tsx:14`, `:51`), and React runs the calls of one `useActionState` one at a time, in order (https://react.dev/reference/react/useActionState, Caveats: "React queues and executes multiple calls to `dispatchAction` sequentially"). It is reachable when:
- the operator submits spend on the same Project from two tabs or two devices at about the same moment (each tab has its own queue);
- anything calls `POST /api/projects/<id>/spend` twice concurrently (`src/app/api/projects/[projectId]/spend/route.ts:12-29`, `src/lib/projects/projects-api.ts:147-172`), for example a script, or a client that retries a slow request while the first is still running.
It can happen in the private beta as it ships: spend recording needs no outside service. Worst outcome: a Project's spend is understated, a Budget alert that should fire does not, and the audit log disagrees with the stored total.

**The fix.**
1. `src/lib/projects/project-repository.ts`: replace `updateSpendByTenantAndId(tenantId, id, spend)` with `addSpendByTenantAndId(tenantId, id, amount)`, which adds `amount` (positive or negative) and returns the Project after the change, or null. Update the in-memory implementation (`:77-88`) to `project.spend += amount`.
2. `src/lib/projects/mongoose-project-repository.ts`: implement it as `findOneAndUpdate({ _id: id, tenantId }, { $inc: { spend: amount } }, { returnDocument: "after" })`, keeping the id check (`:58-60`). This is the same pattern `creditDepositByTenantAndId` already uses (`:91-99`). MongoDB: "`$inc` is an atomic operation within a single document" and "accepts positive and negative values" (https://www.mongodb.com/docs/manual/reference/operator/update/inc/).
3. `src/lib/projects/project-service.ts`: drop the read-then-sum (`:117-128`). Call `addSpendByTenantAndId(tenantId, projectId, parsed.amount)`; null means `ProjectNotFoundError`. The undo becomes `() => repository.addSpendByTenantAndId(tenantId, projectId, -parsed.amount)`, so it takes back only this request's amount and leaves any concurrent spend in place. Budget alerts keep using the returned `updated.spend`, which is now the true running total.
`updateSpendByTenantAndId` has no other caller (only `project-service.ts:124` and `:146`).

**How to prove it.**
- `src/lib/projects/project-spend-service.test.ts`: two `recordSpend` calls of 100 and 50 on one Project, run with `Promise.all`, end with a stored spend of 150. **The plain in-memory repository cannot show the race.** Its `getByTenantAndId` returns the live stored object (`src/lib/projects/project-repository.ts:73-76`) and its write has no `await` (`:77-88`), so the second call reads the first call's write. Checked on December 14 with a throwaway test outside the repository: the plain in-memory repository ends at 150 today, and both results point at the same object, so do not assert on the results' `spend`. Wrap the repository so `getByTenantAndId` returns a copy (`{ ...project }`), as MongoDB does; with that wrapper the same two calls end at 50 today (the 100 is lost). After the fix the stored spend is 150.
- `src/lib/projects/project-service-audit.test.ts` (its `createWorld` already spies on `append`): spend A's audit append is held open, spend B completes, then A's append rejects; the final spend is B's amount alone. Today the undo writes A's `previousSpend` (0), so B is lost too. This one shows the fault with the plain in-memory repository.
- `src/lib/projects/mongoose-project-repository.test.ts` (or the opt-in MongoDB test next to it): twenty concurrent `addSpendByTenantAndId` calls of 1 leave spend 20; a negative amount subtracts.
- Running app: record spend on one Project from two tabs at once and check the Project page shows the sum.

**Not in this ticket.** A repeated request (a retry after the first actually succeeded) counts the spend twice; that needs an idempotency key and is a separate decision. Taking spend back on purpose (a correction): the input allows only positive amounts (`src/lib/projects/schemas.ts:43-45`), and only the undo passes a negative one.

## Comments

- December 15, after the follow-up branch took in `main`: the Record spend form's action is now wrapped by `keepValuesOnError` (`main`'s pull request #43), which keeps the typed amount after a failed save. It still goes through one `useActionState`, so what this ticket says about one tab holds. Lines moved: `useActionState` is at `src/app/dashboard/projects/[projectId]/record-spend-form.tsx:15` and the button's `disabled={pending}` at `:48`.

