---
title: "Ship checklist: the private beta"
---

Updated December 19, 2026. This is the one current list of what stands between AgencyOS and its private beta. It replaces the blocker list in [release-v1.md](release-v1.md) and the "Remaining release gates" in [v1-release-readiness.md](v1-release-readiness.md), which stay as dated records.

Everything under "Where it stands" was checked on a local machine, on the code now on `main`. Pull request #40 took the main readiness work to `main` on December 14, and pull request #48 took the rest on December 15 ([After the merge](#after-the-merge) lists it). Nothing under "Where it stands" was checked on the hosted site: those checks are the owner's, and they are listed in order below.

## What ships

A private beta for one operator:

- The owner signs in with GitHub. Only GitHub accounts on the allowlist get in.
- Real Clients, Projects and Tasks, the approval queue and the audit log (`/dashboard/audit-log`), stored in MongoDB.
- Not included: client sign-in to the portal, public lead capture, live payments, automatic outbound messages, more than one tenant.

This table records the outside services as they are set for the beta's Production on Vercel. The repository cannot see those settings, so each row says when the owner last confirmed it.

| Service | On the beta | How it is reached | Since | What it does on the beta | Last confirmed |
| --- | --- | --- | --- | --- | --- |
| Email (Resend) | On | `RESEND_API_KEY`, `AGENCYOS_EMAIL_FROM` | December 17, 2026 | Sends a client email or SOW once an operator approves it. Nothing is sent without that approval. | December 18 and 19, 2026, Paul |
| Deposits (Stripe) | On, test mode | `STRIPE_SECRET_KEY` (a test-mode key) and `STRIPE_WEBHOOK_SECRET` | December 17, 2026 | An approved Deposit creates a test-mode Checkout link, and the webhook credits the Project once Stripe confirms the payment. No real money moves. | December 18 and 19, 2026, Paul |
| AI model | On, through Vercel AI Gateway | `LLM_PROVIDER=gateway`, `AI_GATEWAY_API_KEY` | December 17, 2026; through the gateway since December 18 | Agent chat with the Project Manager and its teammates, agent memory, and **Run Project Manager evals** on the Evals page. | December 18 and 19, 2026, Paul |
| OpenAI, direct | On | `OPENAI_API_KEY` | December 17, 2026 | The knowledge base's embeddings, which the Research teammate's knowledge tools use. It is why "AI model (OpenAI)" reads "Connected" on the Connections page. Draft suggestions and synthetic agent runs read the key too, but they stay off on Production whatever it is. | December 18 and 19, 2026, Paul |
| Job kickoff (Vercel Workflow) | Off | `AGENCYOS_JOB_KICKOFF_ENABLED` is not set | | Nothing: a Project page has no "Start a job" section, and the job routes answer 404. | December 18 and 19, 2026, Paul |
| Slack, GitHub (agent pull requests), Linear, Monday.com, Figma, Exa | Off | Their variables are not set | | Nothing. Slack notices and tracker mirrors are skipped. | December 18 and 19, 2026, Paul |

Every other outside service is off until its variables are set ([Connecting outside services](integrations.md)), and a request that needs one is refused and names the missing variables.

## Where it stands

| Gate | State | Evidence |
| --- | --- | --- |
| Sign-in | Done in the code | A production build offers GitHub only and refuses the seed passwords and a local demo session, even with the demo flag set. The allowlist is read again on every request, so a removed account is refused on its next request to a deployment built after the change. [Private-beta authentication](private-beta-auth.md) |
| Who may call what | Done in the code | Every route, Server Action and page is listed with its rule and the test that pins it. The list fails when a new one appears without a rule. `npm run test:access` runs these tests alone. |
| Outside services | Done in the code | Every service is a real adapter that does nothing until its variables are set ([ADR-0010](adr/0010-real-integrations-no-stand-ins.md)). On a production build with no key, each connection test refused and named the missing variables, the three webhook routes answered 503, and agent chat and the knowledge base refused at once with the same message. Since December 17, 2026, email, Deposits (in test mode) and the AI model are connected on purpose: [What ships](#what-ships). |
| Production build | Done locally | `npm run prod:check` builds the committed code in production mode and checks it over HTTP: signed out, with three sessions it must refuse, signed in, and after a restart. It passed 61 of 61 checks at commit `c6b8bf4`, and again at `d0996ee` on the follow-up branch. [What it checks](https://github.com/paulweezydesign/agency-os-newerest/blob/main/scripts/prod-check/README.md) |
| Approval queue | Done locally | The browser smoke test, which runs locally with no provider key, denied a gate (nothing sent), had an approval refused because email was not connected (the gate stayed pending), sent two decisions at the same moment (one decision), and recorded a dry-run receipt exactly once. It passed 42 of 42 on December 15, 2026, and again at `d0996ee`. On the beta email is connected, so approving an email sends it: step 8 of the [ten-minute check](#ten-minute-check-on-the-hosted-site). [What it checks](https://github.com/paulweezydesign/agency-os-newerest/blob/main/scripts/ui-check/smoke/README.md) |
| Data safety | Tool, rehearsal and role check done locally | A backup tool, a restore rehearsed into a second database with every kind of record the app stores, and two scans of the whole history for secrets (none found). The smallest database roles were proven on a local MongoDB with access control on: `npm run check:db-roles` runs the app, the operator pilot and the backup tool as restricted users and checks that each is refused everything else. [Data safety](data-safety.md) |
| Operations | Written, not yet carried out | `GET /api/health`, and a runbook for hosted logs, rolling back, stopping access and what to check after an incident. [Hosted operations](runbooks.md#hosted-operations) |
| Audit trail | Done in the code | Tasks, Clients, Projects, approvals, the client pipeline and the agents' tools each write an audit entry. If the entry for a Client or Project write cannot be written, the write is taken back and the operator is told nothing was saved. The browser smoke test creates a Project and finds its entry. Operators read the entries at `/dashboard/audit-log`, newest first, 50 to a page, filtered by correlation id if wanted. [Audit trail](architecture.md#audit-trail) |
| Keyboard, phone, focus and contrast | Done locally | A browser check of 63 page states in both themes, at a desktop and a phone size, found no WCAG A or AA problem, no sideways scrolling down to 320 px and no control without a visible focus indicator, and the smoke test passes 42 of 42 ([Accessibility check](accessibility-check.md)). Both passed again at `d0996ee` on the follow-up branch: 252 page checks with no finding, and 42 of 42. Not tested with a screen reader or on a real phone. |
| Tests | Passing | With MongoDB on, the full test suite passed on the code of pull request #48 (206 test files, 3,420 tests; 13 tests skipped), and the typecheck and lint pass. CircleCI ran the same suite against MongoDB 7.0.50 on #48 and again on `main` after the merge. On the follow-up branch at `d0996ee`, with MongoDB on: 210 test files and 3,571 tests passed (13 skipped). CI now runs on CircleCI on every push: lint, typecheck, the full test suite against MongoDB 7.0.50, and the production build on Node 22 and Node 24 (`.circleci/config.yml`). GitHub Actions runs only CodeQL now, and has not run since December 11 (see step 1 below). |

## After the merge

Pull request #40 was merged before these were finished. They reached `main` in pull request #48 on December 15 (merge commit `9e742f1`), each checked by a second agent except tickets 15 and 16, which say so.

Other sessions brought related work to `main` on their own before #48:

- **Pull request #44** writes an audit entry when a Client or a Project is created, in the API handlers, and adds a page at `/dashboard/audit-log` that shows the latest 100 entries in plain words ("Client created: Acme Co").
- **Pull request #43** keeps what was typed when a form's save fails, on the seven forms that save through `useActionState`. #48 kept it, with one change: when the request itself does not go through, the form no longer carries over an earlier answer's invalid mark or success message ([ticket 11](https://github.com/paulweezydesign/agency-os-newerest/blob/main/.scratch/private-beta/issues/11-a-form-that-fails-to-save-loses-what-was-typed.md)).

What #48 added on top of them:

- **An audit entry for every Client and Project write**, not only creation: recording spend and binding a GitHub repo leave one too. The services write the entry, not the handlers, so each write leaves exactly one; with both designs merged as they were, creating a Client or a Project would have left two. If the entry cannot be written, the write is taken back and the operator is told nothing was saved. `main`'s handlers save the record and only then append, with no undo.
- **One audit log page**, 50 to a page with "Older entries" and "Newest entries" links, a labelled correlation id filter, times in UTC and `main`'s plain-words names. It replaces `main`'s "latest 100" list. Entries `main` already wrote in the hosted database still show, and still link to their Client ([Audit trail](architecture.md#audit-trail)).
- **The database role check** (`npm run check:db-roles`), and how Vercel reaches the database ([Network access from Vercel](data-safety.md#network-access-from-vercel)).
- **The end of the accessibility pass**: the final run and its record, and the fix that makes the smoke test pass 42 of 42.
- **AgencyOS's own error pages**, and failure messages that say what happened in agent chat, the design review form, Record spend and Bind GitHub. On Record spend and Bind GitHub the field is marked invalid only when its value was refused; `main` marks it for any error.
- **Two more tests for the agent chat fix**, for behaviours that had none.
- **Tickets for the smaller faults found on the way** ([Private beta follow-ups](https://github.com/paulweezydesign/agency-os-newerest/blob/main/.scratch/private-beta/spec.md)).


## What only the owner can do, in order

Each step says where the detail is. Tick a box only after its "you should see".

### Land the code

1. - [ ] **Unlock GitHub Actions for CodeQL.** _On hold until the GitHub account is paid. Until then CircleCI's `verify`, `build` and `build-node24` are the checks that count; this step does not block a release._ No job has started on GitHub Actions since commit `7db991b` on December 11, for an account-level reason that only you can fix. Actions now runs only CodeQL (`.github/workflows/codeql.yml`); the verify workflows were removed in pull request #46. Fix it in GitHub's own settings, then re-run the failed CodeQL jobs on the newest commit of `main`. You should see both CodeQL `Analyze` jobs pass. The other checks run on CircleCI (`.circleci/config.yml`, pull request #45) on every push, without this step: `verify` (lint, typecheck, and the full test suite against a MongoDB 7.0.50 replica set), `build` (the production build on Node 22) and `build-node24` (the production build on Node 24). CI uses MongoDB 7.0, not 8.0, because MongoDB 8.0 cannot start on the Linux kernel of CircleCI's hosts. Before you merge a pull request, see those three jobs pass in CircleCI.
2. - [x] **Merge the pull requests.** A merge to `main` deploys to Production on Vercel, with the variables Production has then.
   - [x] Pull request #40, the main readiness work: merged on December 14 (merge commit `cef92a2`).
   - [x] Pull request #48, the follow-up work ([After the merge](#after-the-merge)): merged on December 15 (merge commit `9e742f1`).

### Set up hosting

3. - [x] **Choose the one Vercel project that is the beta.** Chosen on December 14, 2026: `agency-os-newerest` in the `pwdesigns-new-team` team. The first deployment with the beta variables came from merging this note. Three Vercel projects, in two Vercel teams, build this repository on every push: two are named `agency-os-newerest` and one `agency-os-newerest-jlte`. Each deployed the last merge to `main` to its own Production. In each of the two you do not choose, disconnect the repository or delete the project. Each project has its own variables, its own addresses and its own copy of the allowlist.
4. - [x] **Turn on Deployment Protection** for that project, at least Standard Protection, so the generated URL of every older deployment is closed to the public. Older deployments keep the allowlist and the secrets they were built with ([Removing an account](private-beta-auth.md#removing-an-account)).
   - Turned on by Paul on December 17, 2026.
5. - [x] **Create the beta's own database and its user.** A database used for nothing else, and a user with `readWrite` on that database only ([The app's database user](data-safety.md#the-apps-database-user)). Turn on the database provider's own backups where they are offered ([If the database is on Atlas](data-safety.md#if-the-database-is-on-atlas)).
   - **Let Vercel reach it.** Vercel's functions connect from addresses that change, so on Atlas the IP access list has to allow every address, `0.0.0.0/0` ([Atlas: Integrate with Vercel](https://www.mongodb.com/docs/atlas/reference/partner-integrations/vercel/)). The other way is Vercel's Static IPs, a paid option for Pro and Enterprise teams that applies to every environment of the project; the addresses are shared with other Vercel customers ([Vercel: Static IPs](https://vercel.com/docs/networking/static-ips)). With every address allowed, the user's password is all that stands between the internet and the data, and its role decides what a leaked password exposes: use a generated password, and the `readWrite` user, never an administrator. If you connected Atlas through Vercel's integration, it created a `Vercel-Admin-…` user with `readWriteAnyDatabase` and set `MONGODB_URI` to it: replace `MONGODB_URI` with the `readWrite` user's connection string, redeploy, then delete that user ([Network access from Vercel](data-safety.md#network-access-from-vercel)).
6. - [x] **Create the GitHub OAuth App** for the production address, with the callback `https://<production domain>/api/auth/callback/github` ([Operator sign-in](private-beta-auth.md#operator-sign-in)).
7. - [x] **Set the Production variables in Vercel**, and nothing else:
   - `MONGODB_URI`: the connection string of the user from step 5. Paste it straight into Vercel, never into a chat or a ticket.
   - `AUTH_SECRET`: a new random value of 32 characters or more.
   - `AUTH_URL`: `https://<production domain>`.
   - `AUTH_GITHUB_ID` and `AUTH_GITHUB_SECRET`: from step 6.
   - `AGENCYOS_GITHUB_ADMIN_IDS`: your own numeric GitHub account id.
   - Leave the variables in the ["must stay unset" table](data-safety.md#every-variable-the-app-reads) unset. This first setup also left every outside service's variables unset. Services were then connected one at a time: [What ships](#what-ships) lists each one and since when.
8. - [x] **Redeploy**, because a changed variable applies only to new deployments. While the Redeploy button is unavailable on the beta's Vercel team, a merge to `main` does the same. You should see `curl -i https://<production domain>/api/health` answer `200` and `{"status":"ok"}` ([Health check](runbooks.md#health-check)).

### Check the hosted site

9. - [x] **Do the ten-minute check below.**
   - Done on December 17, 2026: all 13 steps passed. On December 18 the audit log was confirmed to show one entry per action (one correlation id listed three entries, each a different step of one request).
10. - [x] **Point an uptime monitor at `/api/health`** ([Health check](runbooks.md#health-check), "From an uptime monitor").
   - Set up by Paul on December 18, 2026.

### Protect the data

11. - [x] **Take the first backup, encrypt it, and store it outside the database provider's account and outside Vercel** ([Take a backup](data-safety.md#take-a-backup), [Encrypt and store it](data-safety.md#encrypt-and-store-it)).
12. - [x] **Rehearse one restore** of that backup into a scratch database, and open records you know in the copy ([Get data back](data-safety.md#get-data-back)). Note how long it took.
   - Done on December 17, 2026. Restore time and backup age were not recorded.
13. - [x] **Decide the routine:** how often you back up (for example before every deployment and at least weekly), where the copies live, who holds the passphrase, and how long copies are kept.
   - Decided on December 17, 2026: back up before every deployment and at least weekly. Encrypted copies live in Google Drive, Paul holds the passphrase, and copies are kept for 90 days.
   - Confirmed by Paul on December 18, 2026: a backup before every deployment and at least weekly, the encrypted copy in his Google Drive, the passphrase in his password manager. He also confirmed that copies are kept for 90 days.
14. - [x] **Rotate any secret that was ever pasted into a chat, ticket, email or screenshot**, then redeploy.
   - Paul changed all of the beta's secrets (reported December 18, 2026). Redeploy after the last change so the new values are in use.

### Record the release

15. - [ ] **Fill in the release record** at the end of this document.

## Ten-minute check on the hosted site

Use the production address. A private browser window makes "signed out" certain. Email (Resend), Deposits (Stripe, test mode) and the AI model are connected on the beta, so step 8 sends one real email. It goes only to the address you give the Client in step 6, which must be one you control.

1. `curl -i https://<production domain>/api/health` answers `200` and `{"status":"ok"}`. The same output shows `x-frame-options: DENY`, `content-security-policy: frame-ancestors 'none'`, `x-content-type-options: nosniff`, `referrer-policy: strict-origin-when-cross-origin` and a `permissions-policy` line.
2. `curl -i https://<production domain>/api/clients` answers `401`.
3. Signed out, open `/dashboard`. You land on the sign-in page, still on the production address. It offers GitHub only: no email or password field.
4. Sign in with your GitHub account. You land on the dashboard.
5. In the browser's developer tools, the cookie `__Secure-authjs.session-token` is marked HttpOnly and Secure, with SameSite `Lax`.
6. On **Clients**, create a Client whose contact email is an address you control and can open now: your own, never a real client's. Step 8 sends a real email to it. Create a Project under the Client and a Task on the Project, then move the Task to "In progress". Reload: all of it is still there.
7. Open `/dashboard/connections`. **Email delivery (Resend)**, **Deposits (Stripe Checkout)**, **Stripe payment webhook** and **AI model (OpenAI)** read "Connected", the page says "4 of 12 connected.", and every other service reads "Not connected". The AI model card checks only `OPENAI_API_KEY`: agent chat runs through Vercel AI Gateway (`LLM_PROVIDER=gateway`), which this page does not show. Press **Test connection** on Email delivery (Resend) and on Deposits (Stripe Checkout). Neither sends, creates or bills anything. Each answers "Connected: …", and Stripe's answer ends with "test-mode secret key" or "test-mode restricted key". If it names a live-mode key, stop: the beta takes test-mode Deposits only, and the app does not refuse a live key.
8. On the Client's page, run the pipeline with a lead score of 70. Leave **Contact email (gated before Resend)** as your address from step 6; change it only to another address you control. The Client's Pipeline line reads `onboard · score 70`. Open the approval queue (**Policy gates** on the dashboard): one `client_email` is waiting, with your address as `"to"` and the subject `Welcome aboard, <Client name>`. The line above its buttons reads "Email delivery (Resend) is connected. Approving sends this email through Resend." Check the address once more, then press **Approve**. The gate moves to **Recent decisions** as `client_email · approved by admin:github:<your GitHub id>`, with "Sent through Resend." and its Resend message id. The email arrives in your inbox with the subject `Welcome aboard, <Client name>`. If it does not, look in spam, then for that message id among the emails sent in Resend. If the gate reads "Failed. Nothing left AgencyOS." or "Outcome unknown. Resend may have acted." instead, stop and follow [Common failures](runbooks.md#common-failures).
9. Open **Audit log** from the dashboard. What you just did is at the top, newest first, each with its time in UTC. The "Action" line under each entry reads, from the top: `policyGates.approve`, `clientPipeline.run`, `policyGates.request`, `tasks.update`, `tasks.create`, `projects.create` and `clients.create`. The headings say the same in words where they can, for example "Client created" with the Client's name. The `policyGates.approve` entry's Result reads "Succeeded". Its correlation id is a link: it opens the three entries the approval, the pipeline run and its request share.
10. Switch the theme and reload. The choice is kept.
11. Sign out. `/dashboard` sends you to sign-in again.
12. Ask someone whose GitHub account is not on the allowlist to try to sign in, or use a second account of your own. GitHub sends them back to AgencyOS's own sign-in page (the address ends in `/signin?error=AccessDenied`). It shows the alert "Sign-in was not completed or this GitHub account is not authorized." above the "Continue with GitHub" button, and they get no further.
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

The first is lint, the typecheck, the tests and the production build, as Vercel runs it. The others are described in [the production build check](https://github.com/paulweezydesign/agency-os-newerest/blob/main/scripts/prod-check/README.md), [the interface check](https://github.com/paulweezydesign/agency-os-newerest/blob/main/scripts/ui-check/README.md) and [the smoke test](https://github.com/paulweezydesign/agency-os-newerest/blob/main/scripts/ui-check/smoke/README.md). Take a backup before you deploy.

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

- **How long a sign-in lasts.** A session lasts 30 days, and a copy of its cookie can be renewed for as long as the account stays on the allowlist ([Removing an account](private-beta-auth.md#removing-an-account)). Shortening it is a small code change. The options are in [ticket 02](https://github.com/paulweezydesign/agency-os-newerest/blob/main/.scratch/private-beta/issues/02-how-long-a-session-lasts-and-what-ends-it.md).
- **A rate limit at Vercel's edge** for the sign-in paths. Not needed for sign-in itself, which takes no password; it only limits floods ([Sign-in endpoints](private-beta-auth.md#sign-in-endpoints-and-why-there-is-no-rate-limiter)).
- **The Vercel plan.** On the Hobby plan runtime logs are kept for one hour and a rollback can only go to the deployment just before the current one ([Hosted logs](runbooks.md#hosted-logs)).

Decided on December 17, 2026: **client email in the beta.** Resend is connected, so an approved client email is sent; each one still needs your approval ([What ships](#what-ships)).

## Known limits of this beta

- **The audit log is read-only and filters only by correlation id.** `/dashboard/audit-log` lists every entry of the tenant, newest first, 50 to a page, and can show the entries of one correlation id. It cannot search by Client, Project, actor or date. An operator's entry for a Client, Project, Task or pipeline run names the role that acted (admin or agent operator), not the person; an approval queue entry names the signed-in account's id.
- **Not tested with a screen reader or on a real phone.** The interface check measures contrast, focus, keyboard order, names and layout in a desktop browser at two sizes. It does not replace a person trying the pages.
- **Some form errors still read only "Invalid request".** The seven dashboard forms (new Client, new Project, Task, artifact, record spend, bind GitHub repo, client email) say what is wrong next to the field that is wrong, mark that field and move focus to it. Other forms, such as the client pipeline's lead score, still say only "Invalid request". A form whose save fails keeps what was typed (passwords excepted) and shows the error. When the request does not go through at all, the form says "The save did not go through. Check your connection and try again." The design review form on a Project page also says when a proxy answered with an error page.
- **A page that fails to render shows AgencyOS's own error page**, with Try again (which asks the server again), links to the dashboard and the home page, and a reference to quote. The reference is the one to search for in the function log; the error itself is never shown in the browser. It was seen in a development run, not on a production build.
- **A chat reply that fails part-way stays incomplete.** The text that arrived stays, marked "Incomplete: the reply stopped here.", and the page says to try again; nothing resumes it. The AI model is on in the beta ([What ships](#what-ships)), so this can happen.
- **The client portal works only in local development.** No hosted account can have the Client role.
- **On a local machine, open the app at `http://localhost:3000`, not at `127.0.0.1`.** The page guard's redirects go to `localhost`, where a session cookie set for `127.0.0.1` is not sent. Step 3 of the ten-minute check shows whether the hosted site keeps its own address.
- **Deposits run in Stripe's test mode.** No Deposit takes real money, and a test payment is credited to the Project like a real one. Only the Connections page's **Test connection** for Stripe says which mode the key is in, and the app does not refuse a live key ([What ships](#what-ships)).
- Limits of the outside services that are on ([What ships](#what-ships)), and of any switched on later, are in [Real integrations: what is done and what is left](real-integrations-status.md) and [Webhook safety, known gaps](webhook-safety.md#known-gaps).

## Later work

- Ticket 35 (recognise a tracker's echo by version): its Linear half is built and waits on your decisions and Linear's live checks before Linear is switched on; its Monday.com half waits on Monday.com's live checks. Also tickets 36 to 39 from the combined review of tickets 30 to 33 and 35, and ticket 34's read-only query on Production ([Real integrations](real-integrations-status.md)).
- The smaller faults found during the readiness work, one ticket each: [Private beta follow-ups](https://github.com/paulweezydesign/agency-os-newerest/blob/main/.scratch/private-beta/spec.md). None blocks the first operator. Tickets 10 and 17, which keep the model provider's errors out of the function log, are resolved.
- A Content Security Policy that also limits scripts. It needs a nonce on every page ([Response headers](private-beta-auth.md#response-headers)).
- An `Origin` or content-type check on the API routes, for the day AgencyOS runs on a custom domain that has other sites on its subdomains ([Session cookies and CSRF](private-beta-auth.md#session-cookies-and-csrf)).
- Form errors that name the field.
- Client sign-in for the portal, public lead capture, live payments, more than one tenant.

## Release record

Fill this in when the beta goes live, and again for each later release.

| | |
| --- | --- |
| Date | _Draft, to confirm on release day._ Beta checks finished December 18, 2026. |
| Commit on `main` | _Draft:_ `cb58b83` (pull request #63). Replace with the commit live on release day if more pull requests merge first. |
| Vercel deployment | _Draft:_ the Production deployment of `cb58b83` in `agency-os-newerest` (`pwdesigns-new-team`). Replace with the release day's deployment. |
| Operator | Paul (the GitHub account in `AGENCYOS_GITHUB_ADMIN_IDS`) |
| Who can roll back | _To confirm:_ Paul, as owner of the `pwdesigns-new-team` Vercel team |
| Backup id taken before the release | _To fill in:_ the encrypted copy in Google Drive taken before the release deployment (the December 17 backup if nothing has deployed since) |
| Ten-minute check done by | Paul, December 17, 2026 (audit log entry check December 18) |
