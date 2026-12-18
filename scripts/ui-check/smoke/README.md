# Smoke test

A local browser test of the "Minimum functional acceptance" list in
`docs/release-v1.md`. It starts the app the same way the UI check does, on
its own fresh test database, works through the real pages as the seed
operator, and prints one line per check: `PASS` or `FAIL`, what was expected
and what was seen. It does not fix anything.

## What it checks

1. **Sign-in and access.** A wrong password is refused with a message. Signed
   out, a dashboard page redirects to sign-in and operator API routes answer
   401. The seed operator signs in and lands on the dashboard. The seed client
   cannot open the dashboard, gets 403 from operator API routes, and is sent
   to the portal on the origin it asked for.
2. **A Client is saved.** A Client with a name and a contact email is created
   through the form and listed. The app is then stopped and started again on
   the same database, and the Client is still listed, with the same values on
   its page and from the API.
3. **Projects and Tasks.** A Project whose Timeline end is before its start
   is refused: the message is shown under Timeline end, that field alone is
   marked invalid and takes focus, and every field keeps what was typed. A
   Project is then created under that Client through the form. A Task is created with the form and moved to "In progress" on the
   board. Its assignee is changed through `PATCH /api/tasks/:id`, because the
   board has no control for it. Each of these actions is looked up in the
   audit log.
4. **Lead score and the pipeline.** The pipeline form runs with scores on
   both sides of each threshold the code uses (read from
   `src/lib/client-pipeline/client-pipeline-service.ts`), at 0 and 100, and
   just outside that range. After each run the Client's stage and score are
   checked on the page and through the API, and so is the email the run
   queued: one pending `client_email` gate for nurture and onboard, none for
   disqualified or a refused score.
5. **The approval queue.** On the gates step 4 queued: a denial records
   `denied`, runs no effect and writes one `policyGates.deny` entry. Approving
   while email is not connected is refused with the reason and leaves the gate
   pending. Two denials sent at the same moment end with one decision; two
   approvals at the same moment are both refused. Then, with the dry-run
   workflow on (as `scripts/workflow-demo` runs it), two approvals of the
   dry-run gate sent at the same moment end with one decision and one dry-run
   receipt, a third approval is refused, and the workflow completes with the
   receipt unchanged.
6. **Theme.** Dark on a first visit. Light survives a reload and a visit to
   another page, and so does switching back to dark.
7. **Project Manager chat.** The page loads, and a message sent without a
   model key shows an error instead of hanging. No model key is set, so no
   model can answer.

Check `0.n` confirms each app start, and `8.1` and `8.2` cover the whole run:
no connection from the app's server to a host other than loopback, and no
request from the pages outside the local app.

## How it stays local

- It refuses a hosted or production shell, and a MongoDB server that is not
  on loopback (the UI check's `assertLocalContext` and `checkDatabases`).
- It creates two databases of its own (`agency_uicheck_test_<id>` and
  `agencyos_pilot_uicheck_test_<id>`) and drops them at the end.
- The app gets the UI check's environment allowlist, so no provider key
  reaches it and no provider is connected.
- `net-guard.cjs` is loaded into every process of the app with
  `NODE_OPTIONS=--require`. It refuses any connection to a host other than
  loopback before it opens, and writes it to `server-network.jsonl`. Check
  `0.n` fails, and the chat message is not sent, unless the guard is in the
  process that serves requests. `next dev` asks registry.npmjs.org for the
  latest Next version when it starts; the guard refuses that too, and 8.1
  lists it apart from the app's own requests.
- The browser refuses every request to another origin. The app listens on
  `127.0.0.1` and is opened as `http://localhost:<port>`, with `AUTH_URL` on
  the same address: Next.js writes a `127.0.0.1` address as `localhost` in the
  page guard's redirects, and the session cookie is not sent across the two.
- The app, the browser and the database connection are stopped at the end,
  in a `finally` block, so a check that throws does not leave them running.

## Running it

You need what the UI check needs: Node, the repository's `node_modules`, a
Chromium for Playwright and a MongoDB server on loopback, named in
`MONGODB_TEST_URI` with a database name containing `test`.

```sh
MONGODB_TEST_URI=mongodb://127.0.0.1:27017/agencyos_test \
  node scripts/ui-check/smoke/run.mjs --out /tmp/smoke
```

Options: `--out <folder>` (required), `--chromium=<path>` and
`--no-sandbox`, as for the UI check. A run took between two and three
minutes once it had the database.

The exit code is 0 only when every check passed and cleanup finished.

## What it writes

- `results.json`: every check with what was expected and what was seen, the
  guard's log, and what the browser recorded (refused requests, console
  errors, error responses).
- `screenshots/<check>.png`: the page at the moment a check failed.
- `server-<n>-<profile>.log`: the output of each `next dev` start.
- `server-network.jsonl`: the processes the guard was loaded into and the
  connections it refused.

## What it cannot do

- Checks 3 and 5 read the `agentactionlogs` collection of the test database
  directly instead of opening the audit log page. They only read.
- It runs `next dev`, not a production build.
- It does not cover a provider that is connected; that needs real
  credentials.
