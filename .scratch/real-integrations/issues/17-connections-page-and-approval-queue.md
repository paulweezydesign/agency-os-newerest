# 17 — Connections page and approval queue

**What to build:** An Agent operator can see which services are connected and test each one, and the approval queue says what really happened.

**Blocked by:** 13 — Policy gate effects, and every adapter

**Status:** ready-for-agent

**Owns:** `src/app/dashboard/connections/`, `src/app/api/integrations/`, `src/lib/integrations/connection-checks.ts` and its test, `src/app/dashboard/policy-gates/`, the dashboard navigation, and the Deposit display on the Project pages.

- `/dashboard/connections` lists every service from the registry: what it is for, connected or not, and the variable names still missing. Never a value.
- A test button per connected service runs its `verify…Connection` through an operator-only API route and shows the account it reached or the reason it failed. It sends, creates and bills nothing.
- The approval queue shows, for a pending gate, whether its service is connected; for a decided gate, `succeeded` with the provider reference, `failed` with the reason, or `unknown`.
- The Project page shows an open Deposit request with its Checkout link.

- [ ] An operator sees the page; a Client and an anonymous visitor do not
- [ ] No credential value reaches the browser (assert it in a test)
- [ ] Both themes and keyboard navigation work
- [ ] Own tests, `npx tsc --noEmit` and `npx eslint` on the owned files pass
