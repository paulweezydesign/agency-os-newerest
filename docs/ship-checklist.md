# Ship checklist: the private beta

Updated December 15, 2026. This is the one current list of what stands between AgencyOS and its private beta. It replaces the blocker list in [release-v1.md](release-v1.md) and the "Remaining release gates" in [v1-release-readiness.md](v1-release-readiness.md), which stay as dated records.

Everything under "Where it stands" was checked on a local machine, on the branch `claude/loving-lamport-xa0t6b` at commit `129fa4a`. Pull request #40 took the main readiness work to `main` on December 14. What was finished after that merge is listed under [After the merge](#after-the-merge) and travels with this version of the checklist. On December 15 the branch took in what other pull requests had brought to `main` in the meantime (#43 to #47); [After the merge](#after-the-merge) says which of its items `main` already had and what changed. Nothing in this document was checked on the hosted site: those checks are the owner's, and they are listed in order below.

## What ships

A private beta for one operator:

- The owner signs in with GitHub. Only GitHub accounts on the allowlist get in.
- Real Clients, Projects and Tasks, the approval queue and the audit log (`/dashboard/audit-log`), stored in MongoDB.
- Every outside service is off: no email, no payments, no Slack, no tracker sync, no AI model. A request that needs one is refused and says which variables are missing. Each service can be switched on later, one at a time ([Connecting outside services](integrations.md)).
- Connected on the beta since: Resend, Stripe (test mode, with its webhook secret) and OpenAI, by December 17, 2026. Approved emails now really send, and approved Deposits create test-mode Checkout links.
- Not included: client sign-in to the portal, public lead capture, live payments, automatic outbound messages, more than one tenant.

## Where it stands

| Gate | State | Evidence |
| --- | --- | --- |
| Sign-in | Done in the code | A production build offers GitHub only and refuses the seed passwords and a local demo session, even with the demo flag set. The allowlist is read again on every request, so a removed account is refused on its next request to a deployment built after the change. [Private-beta authentication](private-beta-auth.md) |
| Who may call what | Done in the code | Every route, Server Action and page is listed with its rule and the test that pins it. The list fails when a new one appears without a rule. `npm run test:access` runs these tests alone. |
| Outside services | Done in the code | Every service is a real adapter that does nothing until its variables are set ([ADR-0010](adr/0010-real-integrations-no-stand-ins.md)). On a production build with no key, each connection test refused and named the missing variables, the three webhook routes answered 503, and agent chat and the knowledge base refused at once with the same message. |
| Production build | Done locally | `npm run prod:check` builds the committed code in production mode and checks it over HTTP: signed out, with three sessions it must refuse, signed in, and after a restart. It passed 61 of 61 checks at commit `c6b8bf4`. [What it checks](../scripts/prod-check/README.md) |
| Approval queue | Done locally | The browser smoke test denied a gate (nothing sent), had an approval refused while email is not connected (the gate stayed pending), sent two decisions at the same moment (one decision), and recorded a dry-run receipt exactly once. [What it checks](../scripts/ui-check/smoke/README.md) |
| Data safety | Tool, rehearsal and role check done locally | A backup tool, a restore rehearsed into a second database with every kind of record the app stores, and two scans of the whole history for secrets (none found). The smallest database roles were proven on a local MongoDB with access control on: `npm run check:db-roles` runs the app, the operator pilot and the backup tool as restricted users and checks that each is refused everything else. [Data safety](data-safety.md) |
| Operations | Written, not yet carried out | `GET /api/health`, and a runbook for hosted logs, rolling back, stopping access and what to check after an incident. [Hosted operations](runbooks.md#hosted-operations) |
| Audit trail | Done in the code | Tasks, Clients, Projects, approvals, the client pipeline and the agents' tools each write an audit entry. If the entry for a Client or Project write cannot be written, the write is taken back and the operator is told nothing was saved. The browser smoke test creates a Project and finds its entry. Operators read the entries at `/dashboard/audit-log`, newest first, 50 to a page, filtered by correlation id if wanted. [Audit trail](architecture.md#audit-trail) |
| Keyboard, phone, focus and contrast | Done locally | A browser check of 63 page states in both themes, at a desktop and a phone size, found no WCAG A or AA problem, no sideways scrolling down to 320 px and no control without a visible focus indicator, and the smoke test passes 42 of 42 ([Accessibility check](accessibility-check.md)). Not tested with a screen reader or on a real phone. |
| Tests | Passing locally | On a clean checkout of commit `129fa4a`, with MongoDB on: the typecheck and lint pass, and the full test suite passes (202 test files, 3,353 tests; 12 tests skipped). The branch's later commits change documents only, until it took in `main` on December 15. CI now runs on CircleCI on every push: lint, typecheck, the full test suite against MongoDB 7.0.50, and the production build on Node 22 and Node 24 (`.circleci/config.yml`). GitHub Actions runs only CodeQL now, and has not run since December 11 (see step 1 below). |

## After the merge

Pull request #40 was merged before these were finished. They are on the branch `claude/loving-lamport-xa0t6b`, each checked by a second agent except tickets 15 and 16, which say so, and the table above describes the code with them in.

Other sessions brought related work to `main` on their own while the branch waited:

- **Pull request #44** writes an audit entry when a Client or a Project is created, in the API handlers, and adds a page at `/dashboard/audit-log` that shows the latest 100 entries in plain words ("Client created: Acme Co").
- **Pull request #43** keeps what was typed when a form's save fails, on the seven forms that save through `useActionState`. It is on `main` now and the branch takes it with one change: when the request itself does not go through, the form no longer carries over an earlier answer's invalid mark or success message ([ticket 11](../.scratch/private-beta/issues/11-a-form-that-fails-to-save-loses-what-was-typed.md)).

Production was redeployed from `main` after #47, so the operator sees #43 and #44 today. What the branch still adds:

- **An audit entry for every Client and Project write**, not only creation: recording spend and binding a GitHub repo leave one too. The services write the entry, not the handlers, so each write leaves exactly one; with both designs merged as they were, creating a Client or a Project would have left two. If the entry cannot be written, the write is taken back and the operator is told nothing was saved. `main`'s handlers save the record and only then append, with no undo.
- **One audit log page**, 50 to a page with "Older entries" and "Newest entries" links, a labelled correlation id filter, times in UTC and `main`'s plain-words names. It replaces `main`'s "latest 100" list. Entries `main` already wrote in the hosted database still show, and still link to their Client ([Audit trail](architecture.md#audit-trail)).
- **The database role check** (`npm run check:db-roles`), and how Vercel reaches the database ([Network access from Vercel](data-safety.md#network-access-from-vercel)).
- **The end of the accessibility pass**: the final run and its record, and the fix that makes the smoke test pass 42 of 42.
- **AgencyOS's own error pages**, and failure messages that say what happened in agent chat, the design review form, Record spend and Bind GitHub. On Record spend and Bind GitHub the field is marked invalid only when its value was refused; `main` marks it for any error.
- **Two more tests for the agent chat fix**, for behaviours that had none.
- **Tickets for the smaller faults found on the way** ([Private beta follow-ups](../.scratch/private-beta/spec.md)).

Until that branch is merged, `main` and Production have none of these: there, recording spend or binding a GitHub repo leaves no audit entry, an entry that cannot be written does not undo its write, and a page that fails shows the framework's own error screen.

## What only the owner can do, in order

Each step says where the detail is. Tick a box only after its "you should see".

### Land the code

1. - [ ] **Unlock GitHub Actions for CodeQL.** No job has started on GitHub Actions since commit `7db991b` on December 11, for an account-level reason that only you can fix. Actions now runs only CodeQL (`.github/workflows/codeql.yml`); the verify workflows were removed in pull request #46. Fix it in GitHub's own settings, then re-run the failed CodeQL jobs on the newest commit of `main`. You should see both CodeQL `Analyze` jobs pass. The other checks run on CircleCI (`.circleci/config.yml`, pull request #45) on every push, without this step: `verify` (lint, typecheck, and the full test suite against a MongoDB 7.0.50 replica set), `build` (the production build on Node 22) and `build-node24` (the production build on Node 24). CI uses MongoDB 7.0, not 8.0, because MongoDB 8.0 cannot start on the Linux kernel of CircleCI's hosts. Before you merge a pull request, see those three jobs pass in CircleCI.
2. - [ ] **Merge the pull requests.** A merge to `main` deploys to Production on Vercel, with the variables Production has now. The steps below can come before or after it.
   - [x] Pull request #40, the main readiness work: merged on December 14 (merge commit `cef92a2`).
   - [ ] The follow-up work on the branch `claude/loving-lamport-xa0t6b` ([After the merge](#after-the-merge)): it needs a pull request of its own, then a merge.

### Set up hosting

3. - [x] **Choose the one Vercel project that is the beta.** Chosen on December 14, 2026: `agency-os-newerest` in the `pwdesigns-new-team` team. The first deployment with the beta variables came from merging this note. Three Vercel projects, in two Vercel teams, build this repository on every push: two are named `agency-os-newerest` and one `agency-os-newerest-jlte`. Each deployed the last merge to `main` to its own Production. In each of the two you do not choose, disconnect the repository or delete the project. Each project has its own variables, its own addresses and its own copy of the allowlist.
4. - [ ] **Turn on Deployment Protection** for that project, at least Standard Protection, so the generated URL of every older deployment is closed to the public. Older deployments keep the allowlist and the secrets they were built with ([Removing an account](private-beta-auth.md#removing-an-account)).
5. - [x] **Create the beta's own database and its user.** A database used for nothing else, and a user with `readWrite` on that database only ([The app's database user](data-safety.md#the-apps-database-user)). Turn on the database provider's own backups where they are offered ([If the database is on Atlas](data-safety.md#if-the-database-is-on-atlas)).
   - **Let Vercel reach it.** Vercel's functions connect from addresses that change, so on Atlas the IP access list has to allow every address, `0.0.0.0/0` ([Atlas: Integrate with Vercel](https://www.mongodb.com/docs/atlas/reference/partner-integrations/vercel/)). The other way is Vercel's Static IPs, a paid option for Pro and Enterprise teams that applies to every environment of the project; the addresses are shared with other Vercel customers ([Vercel: Static IPs](https://vercel.com/docs/networking/static-ips)). With every address allowed, the user's password is all that stands between the internet and the data, and its role decides what a leaked password exposes: use a generated password, and the `readWrite` user, never an administrator. If you connected Atlas through Vercel's integration, it created a `Vercel-Admin-…` user with `readWriteAnyDatabase` and set `MONGODB_URI` to it: replace `MONGODB_URI` with the `readWrite` user's connection string, redeploy, then delete that user ([Network access from Vercel](data-safety.md#network-access-from-vercel)).
6. - [x] **Create the GitHub OAuth App** for the production address, with the callback `https://<production domain>/api/auth/callback/github` ([Operator sign-in](private-beta-auth.md#operator-sign-in)).
7. - [x] **Set the Production variables in Vercel**, and nothing else:
   - `MONGODB_URI`: the connection string of the user from step 5. Paste it straight into Vercel, never into a chat or a ticket.
   - `AUTH_SECRET`: a new random value of 32 characters or more.
   - `AUTH_URL`: `https://<production domain>`.
   - `AUTH_GITHUB_ID` and `AUTH_GITHUB_SECRET`: from step 6.
   - `AGENCYOS_GITHUB_ADMIN_IDS`: your own numeric GitHub account id.
   - Leave every outside service's variables unset, and leave the variables in the ["must stay unset" table](data-safety.md#every-variable-the-app-reads) unset.
8. - [x] **Redeploy**, because a changed variable applies only to new deployments. While the Redeploy button is unavailable on the beta's Vercel team, a merge to `main` does the same. You should see `curl -i https://<production domain>/api/health` answer `200` and `{"status":"ok"}` ([Health check](runbooks.md#health-check)).

### Check the hosted site

9. - [ ] **Do the ten-minute check below.**
10. - [ ] **Point an uptime monitor at `/api/health`** ([Health check](runbooks.md#health-check), "From an uptime monitor").

### Protect the data

11. - [ ] **Take the first backup, encrypt it, and store it outside the database provider's account and outside Vercel** ([Take a backup](data-safety.md#take-a-backup), [Encrypt and store it](data-safety.md#encrypt-and-store-it)).
12. - [ ] **Rehearse one restore** of that backup into a scratch database, and open records you know in the copy ([Get data back](data-safety.md#get-data-back)). Note how long it took.
13. - [ ] **Decide the routine:** how often you back up (for example before every deployment and at least weekly), where the copies live, who holds the passphrase, and how long copies are kept.
14. - [ ] **Rotate any secret that was ever pasted into a chat, ticket, email or screenshot**, then redeploy.

### Record the release

15. - [ ] **Fill in the release record** at the end of this document.

## Ten-minute check on the hosted site

Use the production address. A private browser window makes "signed out" certain.

1. `curl -i https://<production domain>/api/health` answers `200` and `{"status":"ok"}`. The same output shows `x-frame-options: DENY`, `content-security-policy: frame-ancestors 'none'`, `x-content-type-options: nosniff`, `referrer-policy: strict-origin-when-cross-origin` and a `permissions-policy` line.
2. `curl -i https://<production domain>/api/clients` answers `401`.
3. Signed out, open `/dashboard`. You land on the sign-in page, still on the production address. It offers GitHub only: no email or password field.
4. Sign in with your GitHub account. You land on the dashboard.
5. In the browser's developer tools, the cookie `__Secure-authjs.session-token` is marked HttpOnly and Secure, with SameSite `Lax`.
6. Create a Client with a contact email, a Project under it and a Task on the Project. Move the Task to "In progress". Reload: all of it is still there.
7. Open `/dashboard/connections`. Every service reads "Not connected".
8. On the Client's page, run the pipeline with a lead score of 70. Open the approval queue (**Policy gates** on the dashboard): one email is waiting. Press Approve: it is refused, the message names `RESEND_API_KEY`, and the email is still waiting. Press Deny: it is denied and nothing was sent.
9. Open **Audit log** from the dashboard. What you just did is at the top, newest first, each with its time in UTC. The "Action" line under each entry reads, from the top: `policyGates.deny`, `clientPipeline.run`, `policyGates.request`, `tasks.update`, `tasks.create`, `projects.create` and `clients.create`. The headings say the same in words where they can, for example "Client created" with the Client's name. The refused approval left no `policyGates.approve` entry.
10. Switch the theme and reload. The choice is kept.
11. Sign out. `/dashboard` sends you to sign-in again.
12. Ask someone whose GitHub account is not on the allowlist to try to sign in, or use a second account of your own. GitHub sends them back to a page that says "Access Denied", and they get no further.
13. In Vercel, open **Logs** for Production and filter by level Error. Nothing is there from these steps ([Hosted logs](runbooks.md#hosted-logs)).

## Before each later release

Run these on your own machine, with a local MongoDB named by `MONGODB_TEST_URI`. Each uses a database of its own and removes it afterwards.

```bash
npm run build
```

```bash
npm run prod:check -- --out /tmp/prod-check
```

```bash
npm run ui:check -- --out /tmp/ui-check
```

```bash
npm run ui:smoke -- --out /tmp/smoke
```

The first is lint, the typecheck, the tests and the production build, as Vercel runs it. The others are described in [the production build check](../scripts/prod-check/README.md), [the interface check](../scripts/ui-check/README.md) and [the smoke test](../scripts/ui-check/smoke/README.md). Take a backup before you deploy.

After a change to how the app talks to MongoDB (a new collection, a new kind of query, a new index), also run the role check, which needs a MongoDB 8.0 `mongod` binary instead of `MONGODB_TEST_URI` ([Prove the role](data-safety.md#prove-the-role)):

```bash
npm run check:db-roles -- --mongod=/path/to/mongodb/bin/mongod --out /tmp/role-check
```

## If something goes wrong

- The site is down or slow: [Health check](runbooks.md#health-check), then [Hosted logs](runbooks.md#hosted-logs).
- A deployment made things worse: [Rolling back a deployment](runbooks.md#rolling-back-a-deployment). A rollback also brings back the variables that deployment was built with, the allowlist included.
- Someone must lose access now: [Stopping access quickly](runbooks.md#stopping-access-quickly). Pausing the project is the only stop that needs no new deployment.
- Data is wrong or missing: stop writing, then [Get data back](data-safety.md#get-data-back).
- Afterwards: [After an incident](runbooks.md#after-an-incident).

## Decisions waiting on the owner

- **Client email in the beta.** As it ships, an approved client email is refused because Resend is not connected. If you want approved emails to go out, connect Resend first and alone ([Email: Resend](integrations.md#email-resend)). Each email still needs your approval.
- **How long a sign-in lasts.** A session lasts 30 days, and a copy of its cookie can be renewed for as long as the account stays on the allowlist ([Removing an account](private-beta-auth.md#removing-an-account)). Shortening it is a small code change. The options are in [ticket 02](../.scratch/private-beta/issues/02-how-long-a-session-lasts-and-what-ends-it.md).
- **A rate limit at Vercel's edge** for the sign-in paths. Not needed for sign-in itself, which takes no password; it only limits floods ([Sign-in endpoints](private-beta-auth.md#sign-in-endpoints-and-why-there-is-no-rate-limiter)).
- **The Vercel plan.** On the Hobby plan runtime logs are kept for one hour and a rollback can only go to the deployment just before the current one ([Hosted logs](runbooks.md#hosted-logs)).

## Known limits of this beta

- **The audit log is read-only and filters only by correlation id.** `/dashboard/audit-log` lists every entry of the tenant, newest first, 50 to a page, and can show the entries of one correlation id. It cannot search by Client, Project, actor or date. An operator's entry for a Client, Project, Task or pipeline run names the role that acted (admin or agent operator), not the person; an approval queue entry names the signed-in account's id.
- **Not tested with a screen reader or on a real phone.** The interface check measures contrast, focus, keyboard order, names and layout in a desktop browser at two sizes. It does not replace a person trying the pages.
- **Most form errors read only "Invalid request".** A form whose save fails keeps what was typed (passwords excepted) and shows the error. When the request does not go through at all, the form says "The save did not go through. Check your connection and try again." The design review form on a Project page also says when a proxy answered with an error page.
- **A page that fails to render shows AgencyOS's own error page**, with Try again (which asks the server again), links to the dashboard and the home page, and a reference to quote. The reference is the one to search for in the function log; the error itself is never shown in the browser. It was seen in a development run, not on a production build.
- **A chat reply that fails part-way stays incomplete.** The text that arrived stays, marked "Incomplete: the reply stopped here.", and the page says to try again; nothing resumes it. This needs the AI model connected, so it cannot happen in the beta as it ships.
- **The client portal works only in local development.** No hosted account can have the Client role.
- **On a local machine, open the app at `http://localhost:3000`, not at `127.0.0.1`.** The page guard's redirects go to `localhost`, where a session cookie set for `127.0.0.1` is not sent. Step 3 of the ten-minute check shows whether the hosted site keeps its own address.
- Limits of the outside services, once one is switched on, are in [Real integrations: what is done and what is left](real-integrations-status.md) and [Webhook safety, known gaps](webhook-safety.md#known-gaps).

## Later work

- Ticket 35 (recognise a tracker's echo by version), one combined review of tickets 30 to 33, and ticket 34's read-only query on Production ([Real integrations](real-integrations-status.md)). None of these touches the beta while the trackers stay off.
- The smaller faults found during the readiness work, one ticket each: [Private beta follow-ups](../.scratch/private-beta/spec.md). None blocks the first operator. Two belong before a service is switched on: ticket 10 before the AI model key is set, and ticket 08 before Stripe.
- A Content Security Policy that also limits scripts. It needs a nonce on every page ([Response headers](private-beta-auth.md#response-headers)).
- An `Origin` or content-type check on the API routes, for the day AgencyOS runs on a custom domain that has other sites on its subdomains ([Session cookies and CSRF](private-beta-auth.md#session-cookies-and-csrf)).
- Form errors that name the field.
- Client sign-in for the portal, public lead capture, live payments, more than one tenant.

## Release record

Fill this in when the beta goes live, and again for each later release.

| | |
| --- | --- |
| Date | |
| Commit on `main` | |
| Vercel deployment | |
| Operator | |
| Who can roll back | |
| Backup id taken before the release | |
| Ten-minute check done by | |
