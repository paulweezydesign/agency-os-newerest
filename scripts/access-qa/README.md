# AgencyOS private access QA

**Scope:** Rehearse role and tenant authorization over actual HTTP without exposing test identities in a deployed application. This is a runner-scoped test, not a hosted Vercel smoke test.

## Run

Use a private Linux or macOS machine or runner with Bash, Git, Node 24, a matching dependency install for the candidate, and a trusted MongoDB binary that supports replica sets. The harness does not download dependencies or use an existing database. Fetch the candidate in the checkout first if needed.

```bash
bash run.sh /path/to/agency-os-newerest /absolute/path/to/mongod
```

Default application SHA: `1edcd47d72b613107f0326ed920d556b4b6fe78f`. An explicit candidate SHA may be passed as the third argument; use dependencies installed from that exact candidate's lockfile. No live provider credential, existing MongoDB URI, browser cookie, or hosted app secret should be supplied. A compatible disposable runner can run this on loopback with no inbound ports. Do not deploy the fixture copy as a preview or production app. If wiring it into hosted CI, first approve the runner and costs; keep workflow permissions read-only, avoid secrets and do not publish temporary logs as artifacts.

To check the fixture edit alone, without starting MongoDB or Next.js, run `npx vitest run src/lib/access-qa/access-qa-fixture.test.ts` in the checkout.

## What it covers

1. Archives an exact Git commit into a temporary directory. The only fixture edit is a second-tenant synthetic operator in the copied, development-only seed files: its account goes into `src/lib/auth/seed-users.ts`, and its password into `src/lib/demo/demo-credentials.ts` on candidates that have that file (commit `90cb267` and later); on older candidates, such as the default, the password stays in `seed-users.ts`. The edited files are put back once the servers stop, and nothing changes in the checkout. It refuses tracked Next.js environment files.
2. Starts an owned, loopback-only Mongo replica set with a fresh namespace and a loopback Next.js process with a new Auth.js secret. No provider environment is inherited. Both terminate and the fixture directory is removed after a normal test run.
3. Uses real Auth.js sign-ins with separate cookie jars: tenant-A operator, tenant-A signed-in client, and tenant-B operator. An anonymous client has a separate jar. No session injection, mocks of the HTTP route, or production auth changes.
4. Checks anonymous 401, client-role 403, wrong-tenant 404 for reads, starts, resumes and gate decisions, and owner positive controls. MongoDB assertions show no duplicate or unauthorized run/gate/audit and an unchanged pending gate with no effects.

## Verified result

Passed on November 29, 2026, against the exact application commit above, using Node 24.22.3 and MongoDB 7.0.24 in an isolated cloud workspace. These are genuine HTTP/Auth.js/MongoDB results using a disposable runtime. They do not establish a Vercel cross-tenant or client-role case, production readiness, GitHub OAuth for fixture users, or any real delivery. Existing protected Preview and production are unchanged.
