---
title: "Data safety"
---

How to keep the private beta's data safe: a backup that has been restored at least once, a database user that can do no more than the app needs, and secrets kept where they belong.

Everything here was checked on 2026-12-14 against the code on this branch, MongoDB's and Next.js's documentation as it read that day, and a local MongoDB 8.0.40 replica set that runs without access control. The database roles were checked the same day on a second local MongoDB 8.0.40 with access control on ([Prove the role](#prove-the-role)). None of those checks touched the hosted site or a hosted database. What only the owner can do, and what the owner has done since, is collected in the [owner checklist](#owner-checklist) at the end.

Related: [Hosted operations](runbooks.md#hosted-operations) (health check, logs, rollback, stopping access) and [Private-beta authentication](private-beta-auth.md) (sign-in variables).

## Where the data is

AgencyOS keeps its records in MongoDB. Outside services keep their own copies of what was sent to them (Stripe, Resend, Slack, Linear, Monday.com, GitHub). A restore does not change those.

- **The core database**, named in `MONGODB_URI`. The app's models write `clients`, `projects`, `tasks`, `policygates`, `depositrequests`, `webhookevents`, `agentactionlogs`, `agentruns`, `budgetalerts`, `changerequests`, `clientpipelineruns`, `designreviews`, `knowledgedocuments`, `linearsynclogs`, `mondaysynclogs`, `projectartifacts`, `spawnedagents` and `uatchecklists`. The Mastra workflow store adds its `mastra_*` collections to the same database. One of them, `mastra_workflow_snapshot`, holds each suspended client pipeline. Another, `mastra_scorers`, holds agent eval scores from the Evals page (test chats only, never Client data).
- **The operator pilot's database**, named in `AGENCYOS_OPERATOR_PILOT_MONGODB_URI`, only while the [operator pilot](operator-pilot.md) is on. It has one collection, `operator_leads`.

Unique indexes stop a retried request from acting twice: one pipeline run per Client and per run id, one Deposit request per gate and per Checkout Session, one record per webhook event, one gate per request key, one engine snapshot per run. A copy that loses them is not a safe copy. The backup tool below records every index and rebuilds it.

## Backups

### The backup tool

`scripts/backup/run.mjs` writes a logical backup of one database to a folder, and restores such a folder into an empty database. It is plain Node and uses the MongoDB driver the app already has, through Mongoose. Run it from the repository root after `npm ci`. It was tested with Node 22.

| Command | Reads | Does |
| --- | --- | --- |
| `backup <new folder>` | `AGENCYOS_BACKUP_SOURCE_URI` | Reads the database and writes the folder. Sends only reads. |
| `check <folder>` | nothing | Checks the folder against its own manifest. No database. |
| `restore <folder>` | `AGENCYOS_RESTORE_TARGET_URI` | Checks the folder, restores it into an empty database, then verifies the result. |
| `verify <folder>` | `AGENCYOS_RESTORE_TARGET_URI` | Compares a database with the folder. Sends only reads. |

What it does:

- Writes one file per collection, one document per line, in MongoDB Extended JSON canonical mode. An ObjectId, a date, a 32-bit or 64-bit integer, a double, a decimal and binary data come back as the same type ([Extended JSON](https://www.mongodb.com/docs/manual/reference/mongodb-extended-json/)). Before it writes a line, it checks that the line turns back into exactly the stored bytes. If not, it stops.
- Writes `manifest.json`. For each collection it holds the options, the indexes, the number of documents, a SHA-256 of the documents' stored bytes and a SHA-256 of the file. The SHA-256 of `manifest.json` is printed as the backup id.
- Reads every collection twice. If anything changed between the two reads, it stops, deletes the folder and says why.
- Creates the folder with permissions `700` and each file with `600`, so only your user can read them. It refuses a folder that already exists.
- `check`, `restore` and `verify` refuse a folder whose files do not match the manifest, or that holds a file the manifest does not list.
- Restores only into a database with no collections at all. It also refuses the database the backup was taken from. On a replica set it recognises that database through any connection string, because it compares the database name and the replica set's name and members. On a standalone server or a sharded cluster it compares the host names in the connection string instead; there, the rule that the target must have no collections is what protects the source. It only creates collections, inserts documents and builds indexes. It never drops, updates or deletes.
- After a restore, it compares the database with the manifest: the same collections, options and indexes, the same number of documents, the same hashes. A changed value, a changed type, a missing index or an extra document makes it fail.
- Reads connection strings only from those two environment variables. It refuses one given as an argument, because arguments show in process lists and shell history. It never prints them. For an error from the database driver it prints only the error's class and code, because a driver's message can contain a host or part of a connection string.
- Refuses what it cannot copy exactly, and then keeps no folder: views, collections with any option other than a collation or validation rules (for example time series, capped and clustered collections), text indexes, indexes on a field whose name is a whole number, and documents that Extended JSON cannot turn back into the same bytes (for example a date outside the range JavaScript can hold). AgencyOS creates none of these; the test below backs up every collection the app and the Mastra store create. If one ever appears, use `mongodump`.

What it is not:

- **Not point-in-time.** It copies the database as it is while it runs. Anything written later is not in it.
- **Not consistent across collections while someone writes.** It reads one collection after another. The second read catches most writes made during the backup, but it cannot prove that nobody wrote. The beta has one operator: take the backup while nobody uses the app.
- **Not a replacement for the database provider's own backups.** Keep those on as well ([below](#if-the-database-is-on-atlas)).
- **Not encrypted.** The folder holds Client names and emails, Project budgets, drafts and logs in clear text. Encrypt it before it leaves the machine.
- It does not copy database users, roles or `system.*` collections.

### What was tested

`src/lib/backup/backup-restore-mongo.test.ts` is an opt-in suite. Its 10 tests passed on 2026-12-14 against a local MongoDB 8.0.40 replica set:

1. It seeded one of every kind of record the app stores, through the app's own services and models: two Clients run through the real client pipeline (one suspended at a pending gate, which also fills the Mastra store and its snapshot), a Project, a Task, a budget alert, policy gates, a Deposit request, a webhook event, a knowledge document with its embedding, action log entries, an agent run, a spawned agent, a change request, a design review, both sync logs, a project artifact, a UAT checklist and an operator pilot lead. It added a collection with every BSON type, including values at the edges (NaN, both infinities, the smallest and largest doubles, 32-bit and 64-bit integer limits, extreme decimals, dates before 1970 and in year 1, empty and other binary subtypes, an empty field name, a string with a NUL character); a collection with 1,200 documents; a collection whose name has a dot; and unique, sparse, partial, TTL and collation indexes.
2. The backup sent only `find`, `getMore`, `listCollections` and `listIndexes`.
3. A restore into a second, empty database gave the same documents byte for byte, the same indexes and the same collection options. Only reads, `create`, `insert` and `createIndexes` reached the target.
4. After the restore, every unique index refused a duplicate, including all of those named in [Where the data is](#where-the-data-is).
5. The app carried on from the restored copy. It reopened the suspended pipeline run; its gate was denied, and the restored engine snapshot resumed and completed.
6. Restore refused a database that held documents, one that held a single document, and one that held only an empty collection, and changed none of them. It refused the source database, also through a connection string that spelled the host differently and had another option. A target whose name differs from an existing database's only in case failed with MongoDB's code 13297 and nothing was created. It refused a folder with one edited file before it sent anything to the target.
7. `verify` reported a number stored as a different type, a dropped unique index, an added document and an extra collection.
8. The command line ran backup, check, restore and verify end to end. Its output held no connection string and no host.

The unit tests (`src/lib/backup/backup-folder.test.ts`, 37 tests) cover the file format, the permissions, the manifest checks, a file the manifest does not list, a database that changes during a backup, a restore whose result differs from the backup, a file that changes during a restore, connection strings that name no valid database, and what is printed on errors.

Each check that makes the tool refuse or fail was also switched off in turn (29 changes to `scripts/backup/`). Each time at least one test failed, and the files were put back byte for byte. Separately, the command line was run against unreachable hosts, a host name that does not exist, a wrong TLS setting, an unknown authentication mechanism and a malformed host. It printed only an error class and code, never the connection string, the user name or the host.

### Take a backup

1. Choose a time when nobody uses the app. To be sure, [pause the project](runbooks.md#stopping-access-quickly) first.
2. Use a database user that can only read ([Users for backup and restore](#users-for-backup-and-restore)). Its connection string must name the database after the host, as `MONGODB_URI` does. The tool refuses one without, and one whose database name MongoDB does not allow (for example with a trailing slash).
3. Put the connection string in the environment without typing it on the command line. Paste it and press Enter; nothing is shown:

   ```bash
   read -rs AGENCYOS_BACKUP_SOURCE_URI && export AGENCYOS_BACKUP_SOURCE_URI
   ```

4. Back up to a new folder outside the repository, named with the date:

   ```bash
   node scripts/backup/run.mjs backup ~/agencyos-backups/agencyos-2026-12-14
   ```

   It lists each collection with its numbers of documents and indexes, and ends with the backup id. Write the id down with the date. (Inside the repository, `.scratch/backups/` is ignored by Git. A folder outside the repository is harder to commit by mistake.)
5. Run `unset AGENCYOS_BACKUP_SOURCE_URI`.
6. If the operator pilot is on, repeat steps 2 to 5 for the pilot's database, into a folder of its own.
7. Encrypt the folder (next section). Delete the clear-text folder once the encrypted copy is stored and checked.

### Encrypt and store it

These commands were tried on 2026-12-14 with GnuPG 2.4.4 and GNU tar 1.35 on a small backup folder. The encrypted file did not contain the Client's name in readable form, and after decrypting it, `check` passed.

1. Pack and encrypt it with a passphrase. GnuPG asks for the passphrase:

   ```bash
   cd ~/agencyos-backups
   tar -czf - agencyos-2026-12-14 | gpg --symmetric --cipher-algo AES256 --output agencyos-2026-12-14.tar.gz.gpg
   ```

2. Keep the passphrase in a password manager, never next to the file.
3. Copy the `.gpg` file to storage outside the database provider's account and outside Vercel, so that losing one account does not lose both the data and its backup.
4. To use it again, decrypt it and check it:

   ```bash
   gpg --decrypt agencyos-2026-12-14.tar.gz.gpg | tar -xzf -
   node <repository>/scripts/backup/run.mjs check agencyos-2026-12-14
   ```

   `check` must say the folder matches its manifest, with the backup id you wrote down. If it names a file the manifest does not list, such as a `.DS_Store` file a Mac added, delete that file and run `check` again.
5. Delete clear-text folders as soon as you are done with them.

### Get data back

The tool restores only into an empty database. So getting data back means: restore into a new database, check it, then point the app at it. The old database stays as it is until you remove it.

1. Stop writes: [pause the project or take access away](runbooks.md#stopping-access-quickly).
2. Back up the database as it is now, even if it is wrong. It may hold records written after your last good backup.
3. Decrypt the backup you want and run `check` on it ([Encrypt and store it](#encrypt-and-store-it)).
4. Choose a new database name on the same cluster, for example `agencyos_restored_20261214`. Use a database user with `readWrite` on that new database only.
5. Restore:

   ```bash
   read -rs AGENCYOS_RESTORE_TARGET_URI && export AGENCYOS_RESTORE_TARGET_URI
   node scripts/backup/run.mjs restore ~/agencyos-backups/agencyos-2026-12-14
   unset AGENCYOS_RESTORE_TARGET_URI
   ```

   It must end with `Restored and verified: … collections, … documents, … indexes besides _id.` Anything else means it failed, and the target may hold part of the data. Drop that database and start again with a new name.
6. Give the app's database user `readWrite` on the new database ([The app's database user](#the-app’s-database-user)). Change the database name in `MONGODB_URI` in Vercel's environment settings and redeploy: a changed variable applies only to new deployments.
7. Run the [health check](runbooks.md#health-check), sign in, and open Clients and Projects you know.
8. Everything written after the backup was taken is missing. Compare with the outside services as in [After an incident](runbooks.md#after-an-incident): Deposits against Stripe, gates with an unknown outcome, tracker items.
9. Resume the project. Keep the old database until you are sure. Then delete it and remove the app user's access to it.

To rehearse, do steps 3 to 5 and 7 against a scratch database instead of the live one, then delete it.

### The standard tools: mongodump and mongorestore

MongoDB's own Database Tools do the same job and handle more: views, time series, text indexes, and with `--oplog` a dump that stays consistent while writes go on. This part was read in the documentation only ([mongodump](https://www.mongodb.com/docs/database-tools/mongodump/), [mongorestore](https://www.mongodb.com/docs/database-tools/mongorestore/)). The tools are not installed here and were not run.

- `mongodump` writes BSON data files and, per collection, a metadata file with its options and index definitions. `mongorestore` inserts the documents and then rebuilds the indexes ([mongorestore behaviour](https://www.mongodb.com/docs/database-tools/mongorestore/mongorestore-behavior-access-usage/)).
- `mongorestore` only inserts. Where a document with the same `_id` already exists, it does not overwrite it, so restore into an empty database. `--drop` drops each collection in the backup before restoring it: use it only on a database you mean to replace. `--nsFrom` and `--nsTo` restore under another database name.
- Without `--oplog`, a dump taken while someone writes does not show one moment in time ([mongodump behaviour](https://www.mongodb.com/docs/database-tools/mongodump/mongodump-behavior/)). `--oplog` needs a full dump of a replica set member, so it cannot be combined with `--db`. Atlas Free and Flex clusters do not support it ([Atlas limits](https://www.mongodb.com/docs/atlas/reference/free-shared-limitations/)).
- Pass the connection string in a file with `--config` (a YAML file with `uri:` and, if you like, `password:`), not on the command line. MongoDB's documentation warns that a password given on the command line may be visible to tools such as `ps`. Make the file readable only by you.
- Restore with the same version of `mongorestore` as the `mongodump` that made the dump, into the same MongoDB major version.
- Access: `mongodump` needs the `find` action on each database it copies; `read` on that database is enough. On Atlas, MongoDB's documentation says `mongorestore` needs the `Atlas admin` role, because Atlas has no separate restore role. The tool above needs only `readWrite` on the target database.
- The output is not encrypted either.

### If the database is on Atlas

What Atlas offers depends on the cluster's tier ([Back Up Your Cluster](https://www.mongodb.com/docs/atlas/backup-restore-cluster/), read on 2026-12-14):

| Tier | Backups Atlas takes |
| --- | --- |
| Free (`M0`) | None unless you turn on Free cluster backups: billed, a private preview that Atlas may not offer you yet. Then one snapshot a day, the last four kept. No on-demand snapshots. Deleting the cluster deletes its snapshots ([Free cluster backups](https://www.mongodb.com/docs/atlas/backup/cloud-backup/free-cluster-backup/)). Atlas pauses a Free cluster after 30 days with no connections. |
| Flex | Always on: one snapshot a day, starting 24 hours after the cluster was created, the last 8 kept. No on-demand snapshots. Deleting the cluster deletes its snapshots ([Flex cluster backups](https://www.mongodb.com/docs/atlas/backup/cloud-backup/flex-cluster-backup/)). |
| Dedicated (`M10` and larger) | Cloud Backup, on by default; it can be turned off. Scheduled and on-demand snapshots on a policy you set. Continuous Cloud Backup (restore to any point in time) costs extra on Atlas Core clusters. A Backup Compliance Policy stops anyone from deleting backups ([Dedicated cluster backups](https://www.mongodb.com/docs/atlas/backup/cloud-backup/dedicated-cluster-backup/)). |

From a Free or Flex cluster's snapshot Atlas restores only the full cluster. Restoring single databases or collections needs Dedicated clusters on both sides. A snapshot can be downloaded to keep a copy outside Atlas.

To see which row applies, open the project in Atlas and look at the cluster's tier. Then open the cluster's Backup page: it shows whether backups are on and which snapshots exist. Only the owner can check this. Atlas snapshots live in the same Atlas account as the data, so they do not replace an encrypted copy kept elsewhere.

## The app's database user

### What the app asks of the database

This list comes from reading the code and from two runs of the 19 opt-in suites against a local MongoDB 8.0.40: once with the server's command log switched on (270 tests), and once with the driver's command monitoring switched on for every client the tests opened (272 tests). Both runs found the same commands, except that the driver does not report its connection handshakes (`hello`, `isMaster`) and the server also logged one command of its own (`_refreshQueryAnalyzerConfiguration`). The role check below records the commands again, with access control on, and fails when one is missing from this table.

| What | Commands | Sent by | Privilege action needed |
| --- | --- | --- | --- |
| Reads | `find`, `getMore`, `aggregate` with `$match`, `$group` and `$count` only (from `countDocuments`, and from the Mastra store's check for duplicate spans, which it runs when it opens while its spans collection lacks its unique index) | Repositories, Mastra store | `find` |
| Writes | `insert`, `update` (some upserts), `findAndModify` (update and upsert), `delete` | Repositories, Mastra store, pilot store | `insert`, `update`, `remove`; `find` for `findAndModify` |
| Collections created | `create` | Mongoose when a model first initialises; the Mastra store | `createCollection` |
| Indexes built | `createIndexes` | Mongoose `Model.init()`; `ensureModelIndexes` (`src/lib/db/ensure-model-indexes.ts`); the agent run repository; the Mastra store each time it opens | `createIndex` |
| Listing | `listCollections`, `listIndexes` | Mastra store | `listCollections`, `listIndexes` |
| Transactions | reads and writes in a session, then `commitTransaction` or `abortTransaction` | Agent runs (`src/lib/agent-runs/mongoose-agent-run-repository.ts`) | those of the reads and writes inside |
| Health check | `ping` | `GET /api/health` (`src/lib/health/database-check.ts`) | none |
| Connection upkeep | `hello`, `isMaster`, `endSessions` | The driver | none |

MongoDB's [privilege actions reference](https://www.mongodb.com/docs/manual/reference/privilege-actions/) names no action for `ping`, `hello`, `endSessions`, `commitTransaction` or `abortTransaction`.

The app never drops a collection, an index or a database, never lists databases, never uses `$out` or `$merge`, and sends no administrative command. The log also showed `drop`, `dropIndexes`, `dropDatabase` and `listDatabases`. Those came from the tests' own clean-up and checks; no code under `src/` outside the tests sends them. Transactions need a replica set or a sharded cluster, not a standalone server ([Transactions](https://www.mongodb.com/docs/manual/core/transactions/)).

### The role: readWrite on the app's own database

`readWrite` on the app's own database is the smallest built-in role that allows all of the above. `read` allows no writes, and no built-in role lies between the two ([built-in roles](https://www.mongodb.com/docs/manual/reference/built-in-roles/)). Asked with `rolesInfo`, the local MongoDB 8.0.40 listed these actions for `readWrite`, on every non-system collection of that one database and on its `system.js` collection: `changeStream`, `collStats`, `convertToCapped`, `createCollection`, `createIndex`, `createSearchIndexes`, `dbHash`, `dbStats`, `dropCollection`, `dropIndex`, `dropSearchIndex`, `find`, `insert`, `killCursors`, `listCollections`, `listIndexes`, `listSearchIndexes`, `planCacheRead`, `remove`, `renameCollectionSameDB`, `update`, `updateSearchIndex`, and two for queryable encryption.

With access control on, `readWrite` on its own database was enough for all of the app's database work that the role check runs, and the app's user was refused everything else that was tried ([Prove the role](#prove-the-role)).

That still lets the user drop collections and indexes, which the app never does. A custom role with only `find`, `insert`, `update`, `remove`, `createCollection`, `createIndex`, `listCollections`, `listIndexes` and `killCursors` would be narrower. It was not tried here.

Give:

- the user in `MONGODB_URI`: `readWrite` on the core database, nothing else;
- the user in `AGENCYOS_OPERATOR_PILOT_MONGODB_URI`, if the pilot is on: `readWrite` on the pilot's `agencyos_pilot_*` database, nothing else. Use a different user from the core one.

Do not give the app's users:

- any role on another database, or one that covers every database: `readWriteAnyDatabase`, `readAnyDatabase`, `dbAdminAnyDatabase`, `userAdminAnyDatabase`, `root`, or Atlas's `atlasAdmin`;
- `dbAdmin`, `dbOwner` or `userAdmin`, even on their own database. Those add dropping the database, changing collections or managing users;
- `backup`, `restore`, `clusterMonitor`, `clusterManager`, or anything on `admin`, `local` or `config`.

On Atlas ([Configure database users](https://www.mongodb.com/docs/atlas/security-add-mongodb-users/)):

1. In the project, open **Database & Network Access**, then **Add New Database User**. Choose **Password** and use **Autogenerate Secure Password**.
2. Under **Specific Privileges**, add `readWrite` with the database's name.
3. Delete the **Built-in Role** Atlas filled in. A built-in role applies to every cluster in the project. Atlas shows the delete icon only once a second role or privilege is there, so add the specific privilege first.
4. Turn on **Restrict Access to Specific Clusters** and choose the beta's cluster.
5. Click **Add User**. Put the connection string straight into Vercel's environment settings, never in chat or a ticket.

### Network access from Vercel

Checked on 2026-12-14 in MongoDB's [Integrate with Vercel](https://www.mongodb.com/docs/atlas/reference/partner-integrations/vercel/) and Vercel's [Static IPs](https://vercel.com/docs/networking/static-ips) pages. Nothing here was tried on a hosted cluster.

- Vercel's functions connect from addresses that change, and Vercel publishes no fixed range. MongoDB's page says an Atlas cluster that Vercel connects to must allow every address, `0.0.0.0/0`, in its IP access list. Atlas then emails the project's users about that entry.
- The other way is Vercel's Static IPs: a paid option for Pro and Enterprise teams ($100 a month per project, plus data transfer). They apply to every environment of the project, Preview included. Allow every address Vercel shows for the chosen regions. The addresses are shared with a few other Vercel customers, so they narrow who can reach the cluster but do not identify AgencyOS.
- With `0.0.0.0/0`, anyone on the internet can reach the cluster. The database user's password is then the only thing that keeps others out, and its role decides what a leaked password exposes. Use an autogenerated password, the `readWrite` user on the beta's database only, and never an administrator.
- If you connect Atlas through Vercel's own integration, Atlas adds `0.0.0.0/0` itself, creates a user named `Vercel-Admin-<resource name>` with `readWriteAnyDatabase`, and sets `MONGODB_URI` in Vercel. That user can read and write every database on the cluster. Replace `MONGODB_URI` with the connection string of the `readWrite` user above, redeploy, and then delete the `Vercel-Admin-…` user in Atlas.

### Users for backup and restore

Keep these off Vercel. They are used only from your own machine.

- **Backup:** `read` on the database it copies. The tool sends `find`, `getMore`, `listCollections` and `listIndexes`, which `read` allows, and `hello`, which needs no privilege. On Atlas, a temporary user (6 hours, 1 day or 1 week) suits one backup run.
- **Restore:** `readWrite` on the target database only. The tool sends reads, `create`, `insert` and `createIndexes`.

Both were tried with access control on: a backup as a user with `read` only, and a restore and verify as a user with `readWrite` on the target only ([Prove the role](#prove-the-role)).

### Prove the role

MongoDB enforces roles only when access control is on. `scripts/db-role-check/run.mjs` starts a MongoDB of its own with access control on, gives each role in this document to a user of its own, runs the app, the operator pilot and the backup tool as those users, and checks what each user is refused. It passed on 2026-12-14 with MongoDB 8.0.40 and Node 22.

**Part 1, on your machine.** You need MongoDB 8.0's `mongod` binary (`mongosh` is not needed), Linux or macOS, and the repository after `npm ci`. From the repository root, put the path to `mongod` after `--mongod=`:

```bash
node scripts/db-role-check/run.mjs --mongod=/path/to/mongodb/bin/mongod --out ~/agencyos-role-check
```

The npm script `check:db-roles` runs the same file: `npm run check:db-roles -- --mongod=/path/to/mongodb/bin/mongod --out ~/agencyos-role-check`.

It prints one line per step, `PASS` or `FAIL`, with what it expected and what it saw. For a database error that is the error's class and code, never its message; for the backup tool, the line of its output that was expected or the line it failed with. It ends with `Every step passed.` and exit code 0, or `At least one step failed.` and exit code 1. `--out` is optional: that folder gets the same lines, the test output, the backup tool's output and the `mongod` log, with passwords, connection strings and hosts taken out. The run refuses a hosted, CI or production shell, and a `mongod` other than 8.0.

What it does:

1. Makes a temporary folder only your user can read, with the data directory, the log and a random key file. A key file turns access control on ([Deploy a replica set with keyfile access control](https://www.mongodb.com/docs/manual/tutorial/deploy-replica-set-with-keyfile-access-control/)). It starts `mongod` as a one-member replica set on `127.0.0.1` and a free port.
2. Through the [localhost exception](https://www.mongodb.com/docs/manual/core/localhost-exception/) it starts the replica set and creates one administrator. Signed in as it, it creates four users with passwords generated for the run, each on a test database of the run:

   | User | Role |
   | --- | --- |
   | app | `readWrite` on the core database |
   | pilot | `readWrite` on the pilot's `agencyos_pilot_*` database |
   | backup | `read` on the core database |
   | restore | `readWrite` on the restore target |

3. Checks that access control is on before anything else. Without credentials, a read and a write are refused, and so is creating a user once the administrator exists. A wrong password is refused. If any of these is not refused, the run fails there.
4. Runs `src/lib/db-role-check/least-privilege-mongo.test.ts` as the app user and the pilot user. As the app user it builds every model's collection and indexes; writes one of every kind of record through the app's own services, models and stores (the same records the backup test writes through the app); runs the real client pipeline, which opens the Mastra store and suspends at a gate; denies the gate and resumes the run from its stored snapshot; runs an agent run with an injected model, which commits its transactions, and one that aborts its transaction; updates, upserts, deletes and counts through the repositories that do; creates a Client and a Project, records spend and links a repository as a person would, each write adding its entry to the audit log (`agentactionlogs`); reads those entries the way the audit log page does, newest first, a page at a time and by correlation id; reads 111 records, which needs `getMore`; and answers `GET /api/health` through the real route handler with 200 `{"status":"ok"}`. As the pilot user it saves, reads, updates and lists a lead. The driver's command monitoring records every command: each one is in the [table above](#what-the-app-asks-of-the-database), each one in the table was sent (the driver does not report `hello` and `isMaster`), the `aggregate` stages are exactly those the table names, and none was refused.
5. Runs the backup tool as this document tells you to: `backup` as the backup user, then `check`, then `restore` and `verify` as the restore user. It ended with `Restored and verified: 50 collections, 159 documents, 164 indexes besides _id.`
6. Tries what each user must not do. Each was refused with MongoDB's code 13 (not authorized), and nothing changed: the administrator compares each test database's `dbHash`, the collections of `admin` and the user lists before and after each try:
   - the app user: drop its own database; read or write the pilot's database, the restore target or `admin`; create a user; list every database. Asked for the database list the normal way, it is shown only its own database ([listDatabases](https://www.mongodb.com/docs/manual/reference/command/listDatabases/));
   - the pilot user: read the core database;
   - the backup user: insert, update, delete, create a collection, create an index;
   - the restore user: read or write the core database.
7. Stops `mongod` (SIGTERM, then SIGKILL if needed) and deletes the temporary folder, also when a step fails, on an error, and on Ctrl+C or SIGTERM. It was interrupted with SIGINT and with SIGTERM at start-up, during the app's workload, during the backup tool, during the checks of what users must not do, and during the clean-up: each time it ended with `At least one step failed.`, nothing was left running and no folder was left. It was also given a `mongod` path that does not exist and a program that exits at once: it failed and left nothing behind.

The first run found one command the table did not list: when the Mastra store opens a database whose spans collection lacks its unique index, it checks for duplicate spans with an `aggregate` that ends in `$count`. `read` and `readWrite` allow it (it needs `find`). The table now lists it.

What part 1 does not cover:

- the hosted cluster's own settings: Atlas's role names and how it applies a role you choose, a role on every cluster in the project, network access rules, TLS and `mongodb+srv://` connection strings;
- the Next.js server and its pages: the suite calls the app's code and the health route handler in a test process;
- a narrower custom role ([above](#the-role-readwrite-on-the-app’s-own-database)).

Run it again after a change to how the app uses the database.

**Part 2, on your own cluster, with a scratch database.** Only the owner can do this.

1. Create a temporary user with `readWrite` on a scratch database only, for example `agencyos_role_check`, as in the Atlas steps above.
2. Restore a backup into it with the tool, as that user. Expected: `Restored and verified`.
3. Put that user's connection string in `MONGODB_URI` in `.env.local`, and start the app on that database as in the [local OAuth smoke test](private-beta-auth.md#local-oauth-smoke-test-no-deployment-required), or point a protected Preview deployment at it. Leave every outside service unset.
4. Expected: `curl http://localhost:3000/api/health` answers `{"status":"ok"}`. Sign in, open Clients and Projects from the copy, create a new Client, run its pipeline, create a Project, add a Task, and open the approval queue. No page shows an error, and the server output has no `not authorized` line.
5. Delete the scratch database and the user.

## Secrets

### Scan of the repository

Checked on 2026-12-14, without changing the repository:

- **Scanner:** detect-secrets 1.5.0, installed with pip into a scratch folder outside the repository. It ran over every file version reachable from the 29 branches and 40 pull request refs of a mirror of the GitHub repository taken that morning (240 commits, 1,679 distinct file versions; every local commit of that morning is among them), and over the 679 tracked and untracked files in the working tree other than `package-lock.json`, which holds only package hashes. A second scanner, gitleaks, could not be downloaded here.
- **Own search**, over the same file versions and the working tree, for key shapes: Stripe (`sk_`, `rk_`, `pk_`, `whsec_`), GitHub (`ghp_` and the other token prefixes, `github_pat_`), Slack (`xox…-` tokens, webhook URLs), Resend (`re_…`), Linear (`lin_api_…`), OpenAI (`sk-…`), Figma (`figd_…`), AWS and Google keys, private key blocks, JWTs (Monday.com tokens are JWTs), connection strings that carry a password, and `NAME=value` assignments to `*_SECRET`, `*_TOKEN`, `*_API_KEY`, `*PASSWORD` and `EXA_API_KEY` (Exa keys have no fixed prefix).
- **Result: no real secret found.** Every match is a test placeholder (`test-token`, `whsec_test…`, `sk_test_1`, `…placeholder…`, hosts under `example.test` or `example.com`), a variable name, an empty value, or a value generated at run time. Three intended cases:
  - The demo seed passwords, in `src/lib/auth/seed-users.ts` when this scan ran and, since December 19, in `src/lib/demo/demo-credentials.ts`, which no deployed file carries. They are public, and only a server started with `next dev` and the demo flag accepts them ([Seed passwords](private-beta-auth.md#seed-passwords)).
  - A fixed `AUTH_SECRET` in `.circleci/config.yml` (earlier in `.github/workflows/verify.yml`), used only by the CI test build. Never use it on a deployment.
  - Earlier versions of `.env.example` carried a development placeholder for `AUTH_SECRET`.
- **Second check, by another method.** A script read every object in Git's object store directly, reachable or not, in the local clone and in the mirror: 1,657 and 1,679 file versions, and 221 and 240 commit messages. The local clone includes commits made after the mirror was taken. It looked for the key shapes above, and for any run of 24 or more letters, digits and `+/_-` with high Shannon entropy. It printed only where a match was and its length and character classes, never the value. Result: no real secret. The high-entropy runs are commit signatures and session links in commit messages, and made-up Stripe and GitHub identifiers in test fixtures. The flagged assignments are empty values, test placeholders, readable placeholder phrases and values generated at run time.

Env files: `.gitignore` ignores `.env` and every `.env.*` file except `.env.example`, so `.env.local`, `.env.development`, `.env.production` and `.env.test`, which Next.js also loads ([Next.js: environment variables](https://nextjs.org/docs/15/app/guides/environment-variables)), are all ignored. Only `.env.example` was ever committed. Keep values in `.env.local` locally and in Vercel's settings when hosted.

The browser: Next.js puts a variable into browser code only when its name starts with `NEXT_PUBLIC_`; every other variable stays on the server (same page). No `NEXT_PUBLIC_` variable is read anywhere in `src/` or `scripts/`, now or in any earlier commit, and `next.config.ts` passes no `env` to the browser.

### Every variable the app reads

From `src/lib/integrations/registry.ts` and from every `process.env` read in `src/` outside the tests. "Secret" means the value grants access and must stay in the server's secret settings.

| Variable | For | Private beta | Secret |
| --- | --- | --- | --- |
| `MONGODB_URI` | The core database | Required. Its user gets `readWrite` on that database only | Yes |
| `AUTH_SECRET` | Encrypts session cookies | Required. Long and random | Yes |
| `AUTH_URL` | The deployment's URL for sign-in; also the Stripe return links when `AGENCYOS_APP_URL` is unset | Required | No |
| `AUTH_GITHUB_ID`, `AUTH_GITHUB_SECRET` | The GitHub OAuth App | Required | The secret, yes |
| `AGENCYOS_GITHUB_ADMIN_IDS`, `AGENCYOS_GITHUB_OPERATOR_IDS` | Who may sign in, by numeric GitHub id | Required: the one operator | No |
| `RESEND_API_KEY`, `AGENCYOS_EMAIL_FROM`, `AGENCYOS_EMAIL_REPLY_TO` | Client emails, sent when a gate is approved | `RESEND_API_KEY` and `AGENCYOS_EMAIL_FROM` are set on the beta ([What ships](ship-checklist.md#what-ships)); `AGENCYOS_EMAIL_REPLY_TO` is optional. An email is sent only after an operator approves it | The key, yes |
| `STRIPE_SECRET_KEY`, `AGENCYOS_APP_URL`, `STRIPE_WEBHOOK_SECRET` | Deposits through Stripe Checkout | `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` are set on the beta, in test mode ([What ships](ship-checklist.md#what-ships)). A test-mode key only (`sk_test_`, `rk_test_`): no live payments | The key and webhook secret, yes |
| `SLACK_BOT_TOKEN`, `SLACK_CHANNEL` | Slack notices, sent automatically | Leave unset: no automatic outbound actions | The token, yes |
| `LINEAR_API_KEY`, `LINEAR_TEAM_ID`, `LINEAR_WEBHOOK_SECRET` | Linear tracker mirror, pushed automatically on a Task save | Leave unset | Key and webhook secret, yes |
| `MONDAY_API_TOKEN`, `MONDAY_BOARD_ID`, `MONDAY_SIGNING_SECRET`, the `MONDAY_*_COLUMN_ID` and `MONDAY_STATUS_LABEL_*` variables | Monday.com tracker mirror, pushed automatically on a Task save | Leave unset | Token and signing secret, yes |
| `AGENCYOS_GITHUB_TOKEN` | The Project Manager agent opening pull requests | Not needed | Yes |
| `FIGMA_ACCESS_TOKEN` | Figma deep-links on design reviews | Optional | Yes |
| `EXA_API_KEY` | Web research for the Research teammate | Optional | Yes |
| `OPENAI_API_KEY`, `AGENCYOS_EMBEDDING_MODEL`, `MASTRA_MODEL` | Knowledge base embeddings and draft suggestions, and agent chat while `LLM_PROVIDER` is `openai` (the default). `MASTRA_MODEL` sets the agents' model for either provider and defaults to `openai/gpt-4o-mini` | `OPENAI_API_KEY` is set on the beta, for the knowledge base ([What ships](ship-checklist.md#what-ships)). The other two are optional | The key, yes |
| `LLM_PROVIDER`, `AI_GATEWAY_API_KEY`, `MASTRA_MODEL_<AGENT>` | `LLM_PROVIDER=gateway` sends agent model calls through Vercel AI Gateway, billed by Vercel by use; `AI_GATEWAY_API_KEY` signs in outside Vercel. `MASTRA_MODEL_<AGENT>` sets one agent's model ([Connecting outside services](integrations.md#ai-model-and-knowledge-base-openai)) | `LLM_PROVIDER=gateway` and `AI_GATEWAY_API_KEY` are set on the beta ([What ships](ship-checklist.md#what-ships)). `MASTRA_MODEL_<AGENT>` is optional | The key, yes |
| `AGENCYOS_JOB_KICKOFF_ENABLED` | The [one-step job kickoff](job-kickoff.md) on Project pages and its routes. Runs on Vercel Workflow, billed by Vercel by use | Not set on the beta, so the kickoff is off ([What ships](ship-checklist.md#what-ships)). Leave it off unless that billing is agreed | No |
| `AGENCYOS_AGENT_MEMORY`, `AGENCYOS_AGENT_MEMORY_MODEL` | [Agent memory](agent-memory.md): on wherever `MONGODB_URI` is set unless `off`; the Observer's model defaults to `openai/gpt-5-mini` | Optional | No |
| `AGENCYOS_OPERATOR_PILOT`, `AGENCYOS_OPERATOR_PILOT_MONGODB_URI`, `AGENCYOS_OPERATOR_PILOT_REAL_LEADS`, `AGENCYOS_OPERATOR_PILOT_AI_DRAFT` | The [operator pilot](operator-pilot.md). Off on Production whatever the values | Only if you run the pilot on a protected Preview | The URI, yes |

`AUTH_TRUST_HOST` is read by Auth.js, not by the app's code ([Private-beta authentication](private-beta-auth.md)). Details of each outside service are in [Connecting outside services](integrations.md).

Must stay unset on every hosted deployment that holds real data. What each does there, from the code:

| Variable | On Vercel Production | On Vercel Preview |
| --- | --- | --- |
| `AGENCYOS_ENABLE_DEMO_AUTH` | Nothing: demo sign-in needs `NODE_ENV=development`, which a production build never has ([Seed passwords](private-beta-auth.md#seed-passwords)). Keep it unset anyway | Nothing for the same reason. When `true`, the pilot refuses real leads and its shared rehearsal mode |
| `AGENCYOS_DRY_RUN_WORKFLOW`, `AGENCYOS_BETA_WORKFLOW=dry-run` | Nothing (`src/lib/client-pipeline/workflow-api.ts`) | Turns on the synthetic dry-run workflow route. `AGENCYOS_DRY_RUN_WORKFLOW=true` also turns the operator pilot off |
| `AGENCYOS_AGENT_RUN_ENABLED` with `AGENCYOS_AGENT_RUN_PROTECTED_PREVIEW`, `_TENANT_ID`, `_PROJECT_ID`, `_MODEL` | Nothing (`src/lib/agent-runs/runtime-policy.ts`) | Turns on synthetic agent runs, which call OpenAI, when both flags are `true` |
| `AGENCYOS_OPERATOR_PILOT_SHARED_REHEARSAL_DB` | Nothing: the pilot is off | A rehearsal mode for fictional leads only, in the core database's cluster ([operator pilot](operator-pilot.md)) |
| `OPENAI_BASE_URL` | The OpenAI provider bundled in `@mastra/core`, which agent chat uses while `LLM_PROVIDER` is `openai`, sends its requests and `OPENAI_API_KEY` to this URL. Draft suggestions, synthetic agent runs and agent chat refuse to run while it is set | Same |
| `NODE_ENV` | Set by Next.js. Never set it to `development` | Same |
| `VERCEL`, `VERCEL_ENV`, `VERCEL_TARGET_ENV` | Set by Vercel. Never set them by hand | Same |

Never on Vercel: `AGENCYOS_BACKUP_SOURCE_URI`, `AGENCYOS_RESTORE_TARGET_URI` (the backup tool) and `MONGODB_TEST_URI` (opt-in tests).

## Owner checklist

Only the owner can do these:

- [x] Use a database of its own for the beta, and a separate one for the pilot if it runs. Never a development, demo or shared database. Done for the beta on 2026-12-15 ([ship checklist](ship-checklist.md), step 5).
- [x] Create the app's database user with `readWrite` on that database only, put its connection string in Vercel, and redeploy. Do the same for the pilot's user. Done for the beta on 2026-12-15 ([ship checklist](ship-checklist.md), steps 5, 7 and 8).
- [ ] Prove the role on your own cluster with a scratch database ([Prove the role](#prove-the-role), part 2). Part 1 passed locally on 2026-12-14; run it again with one command after changing how the app uses the database.
- [ ] Check what backups the database provider keeps for this cluster and turn them on where they are offered ([If the database is on Atlas](#if-the-database-is-on-atlas)).
- [x] Decide how often to back up, for example before every deployment and at least weekly, and who does it. Decided on 2026-12-17: before every deployment and at least weekly.
- [x] Decide where the encrypted copies live (outside the database provider's account and outside Vercel) and who holds the passphrase. Decided on 2026-12-17: Google Drive; Paul holds the passphrase.
- [x] Decide how long copies are kept. Delete older copies and every clear-text folder. Decided on 2026-12-17: 90 days.
- [x] Rehearse one restore with your own data into a scratch database ([Get data back](#get-data-back)). Note the backup's age and how long the restore took, and open records you know in the restored copy. Done on 2026-12-17; restore time and backup age were not recorded.
- [x] Rotate every secret that was ever pasted into a chat, ticket, email or screenshot: the database user's password, `AUTH_SECRET`, `AUTH_GITHUB_SECRET` and any provider key. Then redeploy. Paul changed all of the beta's secrets, reported on 2026-12-18 ([ship checklist](ship-checklist.md), step 14).
- [ ] Check in Vercel's environment settings that the variables in the "must stay unset" table are unset for Production, and for every Preview that holds real data.
