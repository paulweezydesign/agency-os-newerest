import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { rmSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import mongoose from "mongoose";
import { ownedProcessGroup, stopApp } from "../workflow-demo/lifecycle.mjs";
import { mongodVersion, roleCheckUri } from "./config.mjs";

const { MongoClient } = mongoose.mongo;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// The two ports other local MongoDB servers use here.
const TAKEN_PORTS = new Set([27017, 27117]);
const REPLICA_SET = "rolecheck";

export const readMongodVersion = async (binary) => mongodVersion((await promisify(execFile)(binary, ["--version"], { timeout: 10_000 })).stdout);

/**
 * A fresh folder only this user can read, holding the data directory, the log
 * and a random key file. A key file of 6 to 1024 base64 characters with no
 * group or world permissions turns access control on:
 * https://www.mongodb.com/docs/manual/tutorial/deploy-replica-set-with-keyfile-access-control/
 */
export const createWorkspace = async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "agencyos-role-check-"));
  await chmod(folder, 0o700);
  const workspace = { folder, data: path.join(folder, "data"), keyFile: path.join(folder, "keyfile"), log: path.join(folder, "mongod.log") };
  await mkdir(workspace.data, { mode: 0o700 });
  await writeFile(workspace.keyFile, randomBytes(756).toString("base64"), { mode: 0o400 });
  return workspace;
};

export const removeWorkspace = async (workspace) => {
  await rm(workspace.folder, { recursive: true, force: true });
  const left = await stat(workspace.folder).then(() => true, (error) => (error.code === "ENOENT" ? false : Promise.reject(error)));
  if (left) throw new Error("The temporary folder is still there");
};

export const freePort = async () => {
  for (;;) {
    const server = createServer();
    await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    await new Promise((resolve) => server.close(resolve));
    if (!TAKEN_PORTS.has(port)) return port;
  }
};

/** Starts mongod on loopback in its own process group, as a one-member replica set with the key file. */
export const startMongod = ({ binary, workspace, port }) => {
  const child = spawn(binary, [
    "--dbpath", workspace.data, "--logpath", workspace.log,
    "--port", String(port), "--bind_ip", "127.0.0.1", "--nounixsocket",
    "--replSet", REPLICA_SET, "--keyFile", workspace.keyFile,
    "--setParameter", "diagnosticDataCollectionEnabled=false",
  ], { detached: true, stdio: "ignore" });
  return { child, group: ownedProcessGroup(child.pid), port };
};

export const stopMongod = (mongod) => stopApp(mongod.child, 20_000, mongod.group);

/** Last resort when the process exits before the cleanup ran: no mongod and no key outlive the run. */
export const forceCleanup = (mongod, workspace) => {
  if (mongod) mongod.group.signal("SIGKILL");
  if (workspace) rmSync(workspace.folder, { recursive: true, force: true });
};

const unauthenticated = (port) => new MongoClient(roleCheckUri({ port }), { serverSelectionTimeoutMS: 2_000 });

const until = async (mongod, check, what) => {
  for (let attempt = 0; attempt < 60; attempt++) {
    if (mongod.child.exitCode !== null || mongod.child.signalCode !== null) throw new Error("mongod exited; see its log");
    if (await check().catch(() => false)) return;
    await delay(500);
  }
  throw new Error(`mongod did not ${what} in time`);
};

/**
 * Through the localhost exception, which allows replSetInitiate and the first
 * user only, starts the replica set and creates the administrator:
 * https://www.mongodb.com/docs/manual/core/localhost-exception/
 */
export const initiateWithAdministrator = async (mongod, { name, password, roles }) => {
  await until(mongod, async () => {
    const probe = unauthenticated(mongod.port);
    try {
      return Boolean(await probe.db("admin").command({ hello: 1 }));
    } finally {
      await probe.close();
    }
  }, "answer");
  const client = unauthenticated(mongod.port);
  try {
    await client.db("admin").command({ replSetInitiate: { _id: REPLICA_SET, members: [{ _id: 0, host: `127.0.0.1:${mongod.port}` }] } });
    // The first user can be added only once the replica set has elected a primary.
    await until(mongod, async () => (await client.db("admin").command({ hello: 1 })).isWritablePrimary === true, "become primary");
    await client.db("admin").command({ createUser: name, pwd: password, roles });
  } finally {
    await client.close();
  }
};
