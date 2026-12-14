import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdtemp, symlink } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import mongoose from "mongoose";
import { copyDemoSource, ownedProcessGroup } from "../workflow-demo/lifecycle.mjs";
import { validateCheckMongo } from "./config.mjs";

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

export async function freePort() {
  const server = createServer();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  return port;
}

/** A copy of the source to run from, so the check neither writes into the repository nor follows edits made during the run. */
export async function copyWorkspace(root) {
  const workspace = await mkdtemp(path.join(tmpdir(), "agency-ui-check-"));
  await copyDemoSource(root, workspace);
  await symlink(path.join(root, "node_modules"), path.join(workspace, "node_modules"), "dir");
  return workspace;
}

/**
 * Starts `next dev` on loopback in its own process group. The caller stops it with cleanupRuntime.
 * The app is opened as localhost: Next.js writes a 127.0.0.1 host as localhost in the page
 * guard's redirects, and a session cookie set for one name is not sent to the other.
 */
export function startApp({ root, workspace, env, port, logFile }) {
  const child = spawn(process.execPath, [path.join(root, "node_modules/next/dist/bin/next"), "dev", "--hostname", "127.0.0.1", "--port", String(port)],
    { cwd: workspace, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  const log = createWriteStream(logFile);
  child.stdout.pipe(log);
  child.stderr.pipe(log);
  return { child, group: ownedProcessGroup(child.pid), url: `http://localhost:${port}`, logFile };
}

export async function appReady(app, interrupted) {
  for (let attempt = 0; attempt < 240 && !interrupted() && app.child.exitCode === null; attempt++) {
    try {
      if ((await fetch(`${app.url}/signin`, { signal: AbortSignal.timeout(2000) })).ok) return;
    } catch { /* still compiling */ }
    await delay(500);
  }
  throw new Error(`The local app did not become ready; see ${app.logFile}`);
}

/** Drops one of the check's own databases, and nothing else. */
export async function dropCheckDatabase(uri) {
  const database = validateCheckMongo(uri);
  const connection = await mongoose.createConnection(uri, { serverSelectionTimeoutMS: 10000 }).asPromise();
  try {
    if (connection.name !== database) throw new Error("Refusing to drop a database the check does not own");
    await connection.dropDatabase();
  } finally {
    await connection.close();
  }
}
