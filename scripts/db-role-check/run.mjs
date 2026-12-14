#!/usr/bin/env node
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";
import { SOURCE_URI_VARIABLE, TARGET_URI_VARIABLE } from "../backup/lib.mjs";
import { assertLocalContext } from "../workflow-demo/config.mjs";
import { ownedProcessGroup, stopApp } from "../workflow-demo/lifecycle.mjs";
import {
  ADMIN_USER, APP_URI_VARIABLE, AUTHENTICATION_FAILED, PILOT_URI_VARIABLE, REPORT_VARIABLE, SUITE_FILE,
  childEnvironment, documentedCommands, formatStep, outcome, parseRoleCheckArgs, refusalStep,
  roleCheckDatabases, roleCheckUri, roleCheckUsers, scrub,
} from "./config.mjs";
import {
  createWorkspace, forceCleanup, freePort, initiateWithAdministrator, readMongodVersion, removeWorkspace, startMongod, stopMongod,
} from "./mongod.mjs";

const { MongoClient } = mongoose.mongo;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const password = () => randomBytes(24).toString("base64");
const attempt = (action) => Promise.resolve().then(action).then((value) => ({ value }), (error) => ({ error }));
const matching = (text, part) => text.split("\n").find((line) => line.includes(part))?.trim() ?? text.trim().split("\n").at(-1) ?? "";

class AccessControlOff extends Error {}

const newClient = (uri) => new MongoClient(uri, { serverSelectionTimeoutMS: 5_000, appName: "agencyos-role-check" });
const connect = (uri) => newClient(uri).connect();

const run = async (options) => {
  try {
    assertLocalContext();
  } catch {
    throw new Error("The role check runs only in a local shell, not in a hosted, CI or production one");
  }
  if (process.platform === "win32") throw new Error("The role check needs POSIX process groups; use Linux or macOS");
  const out = options.out && path.resolve(options.out);
  if (out) await mkdir(out, { recursive: true, mode: 0o700 });
  const version = await readMongodVersion(options.mongod);

  const databases = roleCheckDatabases(randomBytes(8).toString("hex"));
  const users = roleCheckUsers(databases);
  const passwords = Object.fromEntries([["admin", password()], ...users.map((user) => [user.key, password()])]);
  const hide = { secrets: Object.values(passwords), hosts: [hostname()] };
  const lines = [];
  const logs = {};
  const say = (line) => {
    lines.push(line);
    console.log(line);
  };
  let passed = true;
  const record = (step) => {
    passed &&= step.ok;
    say(formatStep(step));
    return step.ok;
  };

  let workspace;
  let mongod;
  let port;
  let interrupted = false;
  const children = new Set();
  const clients = [];
  const connecting = [];
  const uriFor = (key, database) => roleCheckUri({ port, database, user: users.find((user) => user.key === key).name, password: passwords[key] });
  // Every client is known before it connects, so one still connecting when a step throws is closed too.
  const open = (uri) => {
    const client = newClient(uri);
    clients.push(client);
    const connected = client.connect();
    connecting.push(connected);
    return connected;
  };
  const stopEverything = () => {
    interrupted = true;
    for (const stop of children) void stop().catch(() => undefined);
    if (mongod) void stopMongod(mongod).catch(() => undefined);
  };
  const lastResort = () => forceCleanup(mongod, workspace);
  process.on("SIGINT", stopEverything);
  process.on("SIGTERM", stopEverything);
  process.on("exit", lastResort);

  /** Runs node with an allowlisted environment, in its own process group, and returns its scrubbed output. */
  const runNode = (args, env) => new Promise((resolve, reject) => {
    if (interrupted) return reject(new Error("Interrupted"));
    const child = spawn(process.execPath, args, { cwd: root, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    const group = ownedProcessGroup(child.pid);
    const stop = () => stopApp(child, 10_000, group);
    children.add(stop);
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.once("error", reject);
    child.once("close", (code) => {
      children.delete(stop);
      resolve({ code, output: scrub(output, hide) });
    });
  });

  try {
    workspace = await createWorkspace();
    port = await freePort();
    mongod = startMongod({ binary: options.mongod, workspace, port });
    if (interrupted) throw new Error("Interrupted");
    await initiateWithAdministrator(mongod, { name: ADMIN_USER.name, password: passwords.admin, roles: ADMIN_USER.roles });
    const admin = await open(roleCheckUri({ port, user: ADMIN_USER.name, password: passwords.admin }));
    for (const user of users) {
      await admin.db("admin").command({ createUser: user.name, pwd: passwords[user.key], roles: user.roles });
    }
    record({ name: `start MongoDB ${version} with a key file, one administrator and four users`, ok: true, expected: "started", seen: "started" });

    // Access control first: without it every later refusal would be missing and the app's workload would pass by accident.
    const anonymous = await open(roleCheckUri({ port, database: databases.core }));
    const accessOn = [
      record(refusalStep("no credentials: read", await attempt(() => anonymous.db(databases.core).collection("clients").findOne({})))),
      record(refusalStep("no credentials: write", await attempt(() => anonymous.db(databases.core).collection("clients").insertOne({ probe: true })))),
      record(refusalStep("no credentials: create a user now that the administrator exists (localhost exception closed)",
        await attempt(() => anonymous.db("admin").command({ createUser: "rolecheck_intruder", pwd: password(), roles: [] })))),
    ];
    const wrong = await attempt(() => connect(roleCheckUri({ port, database: databases.core, user: users[0].name, password: password() })).then((client) => client.close()));
    accessOn.push(record({ name: "a wrong password", ok: wrong.error?.code === AUTHENTICATION_FAILED, expected: `refused (code ${AUTHENTICATION_FAILED})`, seen: outcome(wrong) }));
    if (accessOn.includes(false)) throw new AccessControlOff("Access control is not on, so nothing else can be proven");

    const signIns = await Promise.all(users.map((user) => attempt(() => open(uriFor(user.key, user.database)).then((client) => client.db(user.database).command({ ping: 1 })))));
    record({ name: "each of the four users signs in", ok: signIns.every((result) => "value" in result), expected: "4 signed in", seen: signIns.map(outcome).join(", ") });

    // The app's own workload, as the app user and the pilot user.
    const report = path.join(workspace.folder, "commands.json");
    const suite = await runNode([path.join(root, "node_modules/vitest/vitest.mjs"), "run", SUITE_FILE], childEnvironment(process.env, {
      NO_COLOR: "1", [APP_URI_VARIABLE]: uriFor("app", databases.core), [PILOT_URI_VARIABLE]: uriFor("pilot", databases.pilot), [REPORT_VARIABLE]: report,
    }));
    logs["app-workload.log"] = suite.output;
    const tests = /^\s*Tests\s+(\d.*)$/m.exec(suite.output)?.[1]?.trim() ?? "no test summary";
    record({ name: "the app's workload as the app user, and the pilot's as the pilot user", ok: suite.code === 0 && !/skipped|failed/.test(tests), expected: "every test passed, none skipped", seen: tests });
    const sent = await readFile(report, "utf8").then((text) => JSON.parse(text).commands, () => []);
    const documented = documentedCommands(await readFile(path.join(root, "docs/data-safety.md"), "utf8")).commands;
    record({
      name: "the commands the app sent are all in the document's table",
      ok: sent.length > 0 && sent.every((command) => documented.includes(command)),
      expected: "a subset of the table", seen: sent.join(", ") || "no report",
    });

    // The backup tool, the way docs/data-safety.md tells the owner to run it.
    const folder = path.join(workspace.folder, "backup");
    logs["backup-tool.log"] = "";
    for (const [command, variable, uri, expected] of [
      ["backup", SOURCE_URI_VARIABLE, uriFor("backup", databases.core), "Backup id"],
      ["check", undefined, undefined, "The folder matches its manifest"],
      ["restore", TARGET_URI_VARIABLE, uriFor("restore", databases.restore), "Restored and verified"],
      ["verify", TARGET_URI_VARIABLE, uriFor("restore", databases.restore), "equals backup"],
    ]) {
      const tool = await runNode([path.join(root, "scripts/backup/run.mjs"), command, folder], childEnvironment(process.env, variable ? { [variable]: uri } : {}));
      logs["backup-tool.log"] += `$ node scripts/backup/run.mjs ${command}\n${tool.output}\n`;
      const user = variable === SOURCE_URI_VARIABLE ? " as the backup user" : variable ? " as the restore user" : "";
      record({ name: `backup tool: ${command}${user}`, ok: tool.code === 0 && tool.output.includes(expected), expected: `exit 0, "${expected}"`, seen: `exit ${tool.code}, ${matching(tool.output, expected)}` });
    }

    // Negative controls. Each must be refused and leave every database as it was.
    const fingerprint = async () => JSON.stringify(await Promise.all([
      ...Object.values(databases).map((name) => admin.db(name).command({ dbHash: 1 }).then((hash) => hash.md5)),
      admin.db("admin").listCollections({}, { nameOnly: true }).toArray().then((list) => list.map((info) => info.name).sort()),
      ...["admin", databases.core].map((name) => admin.db(name).command({ usersInfo: 1 }).then((info) => info.users.map((user) => user.user).sort())),
    ]));
    const [app, pilot, backup, restore] = await Promise.all(users.map((user) => open(uriFor(user.key, user.database))));
    const core = (client) => client.db(databases.core).collection("clients");
    const controls = [
      ["app user: drop its own database", () => app.db(databases.core).dropDatabase()],
      ["app user: read the pilot's database", () => app.db(databases.pilot).collection("operator_leads").findOne({})],
      ["app user: write the pilot's database", () => app.db(databases.pilot).collection("operator_leads").insertOne({ probe: true })],
      ["app user: read the restore target", () => app.db(databases.restore).collection("clients").findOne({})],
      ["app user: write the restore target", () => app.db(databases.restore).collection("clients").insertOne({ probe: true })],
      ["app user: read admin's user list", () => app.db("admin").collection("system.users").findOne({})],
      ["app user: write the admin database", () => app.db("admin").collection("rolecheck_probe").insertOne({ probe: true })],
      ["app user: create a user", () => app.db(databases.core).command({ createUser: "rolecheck_extra", pwd: password(), roles: [{ role: "root", db: "admin" }] })],
      ["app user: list every database", () => app.db("admin").command({ listDatabases: 1, nameOnly: true, authorizedDatabases: false })],
      ["pilot user: read the core database", () => core(pilot).findOne({})],
      ["backup user: insert", () => core(backup).insertOne({ probe: true })],
      ["backup user: update", () => core(backup).updateOne({}, { $set: { probe: true } })],
      ["backup user: delete", () => core(backup).deleteOne({})],
      ["backup user: create a collection", () => backup.db(databases.core).createCollection("rolecheck_probe")],
      ["backup user: create an index", () => core(backup).createIndex({ probe: 1 })],
      ["restore user: read the core database", () => core(restore).findOne({})],
      ["restore user: write the core database", () => core(restore).insertOne({ probe: true })],
    ];
    for (const [name, action] of controls) {
      if (interrupted) break;
      const before = await fingerprint();
      const step = refusalStep(name, await attempt(action));
      const unchanged = before === await fingerprint();
      record({ ...step, ok: step.ok && unchanged, expected: `${step.expected}, data unchanged`, seen: `${step.seen}, data ${unchanged ? "unchanged" : "CHANGED"}` });
    }
    // Without the listDatabases action MongoDB lists only the databases a user has privileges on:
    // https://www.mongodb.com/docs/manual/reference/command/listDatabases/
    const listed = await attempt(async () => (await app.db("admin").admin().listDatabases({ nameOnly: true })).databases.map((entry) => entry.name).sort());
    record({ name: "app user: the database list shows only its own", ok: JSON.stringify(listed.value) === JSON.stringify([databases.core]), expected: "its own database only", seen: "value" in listed ? `${listed.value.length} database(s), ${listed.value.includes(databases.core) ? "its own among them" : "not its own"}` : outcome(listed) });
    if (interrupted) throw new Error("Interrupted");
  } catch (error) {
    passed = false;
    say(`FAIL ${interrupted ? "interrupted" : error instanceof AccessControlOff ? error.message : `the run stopped: ${scrub(outcome({ error }), hide)}`}`);
  } finally {
    await Promise.allSettled(connecting);
    await Promise.all(clients.map((client) => client.close().catch(() => undefined)));
    for (const stop of children) await stop().catch(() => undefined);
    let cleaned = true;
    if (mongod) {
      const stopped = await attempt(() => stopMongod(mongod));
      cleaned = record({ name: "stop mongod (process group, SIGTERM then SIGKILL)", ok: "value" in stopped, expected: "stopped", seen: "value" in stopped ? "stopped" : outcome(stopped) });
    }
    if (workspace) {
      logs["mongod.log"] = scrub(await readFile(workspace.log, "utf8").catch(() => ""), hide);
      const removed = await attempt(() => removeWorkspace(workspace));
      cleaned = record({ name: "delete the temporary folder with the data and the key file", ok: "value" in removed, expected: "deleted", seen: "value" in removed ? "deleted" : outcome(removed) }) && cleaned;
    }
    process.off("SIGINT", stopEverything);
    process.off("SIGTERM", stopEverything);
    if (cleaned) process.off("exit", lastResort);
  }
  // A signal that arrives once every check has run still ends the run as a failure, never as a pass.
  if (interrupted && passed) record({ name: "finish without an interrupt", ok: false, expected: "no signal", seen: "interrupted during the clean-up" });

  say(passed ? "Every step passed." : "At least one step failed.");
  if (out) {
    for (const [file, text] of Object.entries({ "role-check.log": `${lines.join("\n")}\n`, ...logs })) {
      await writeFile(path.join(out, file), text, { mode: 0o600 });
    }
    console.log(`Logs: ${out}`);
  }
  return passed;
};

const options = (() => {
  try {
    return parseRoleCheckArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exit(2);
  }
})();
process.exitCode = await run(options).then((passed) => (passed ? 0 : 1), (error) => {
  console.error(`The role check could not start: ${scrub(error.message)}`);
  return 1;
});
// The cleanup has run by now. A handle a failed step left open must not keep this process, or whoever waits on it, waiting.
setTimeout(() => process.exit(), 5_000).unref();
