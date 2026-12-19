#!/usr/bin/env node
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import mongoose from "mongoose";
import { encode } from "next-auth/jwt";
import { assertLocalContext } from "../workflow-demo/config.mjs";
import { bounded, cleanupRuntime, ownedProcessGroup } from "../workflow-demo/lifecycle.mjs";
import { afterRestartChecks, refusedSessionChecks, signedInChecks, signedOutChecks } from "./checks.mjs";
import {
  LISTED_ACCOUNT, UNLISTED_ACCOUNT, checkDatabase, demoToken, filesContaining, filesUnder, githubToken, parseProdCheckArgs,
  parseRouteTable, parseSeedAdmin, parseSeedPasswords, prodEnvironment, routeTableProblems, tracedAppFiles, unexpectedLogLines,
  validateProdCheckMongo,
} from "./config.mjs";

const execute = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const next = path.join(root, "node_modules/next/dist/bin/next");
// On plain HTTP Auth.js uses this cookie name, and the name is also the encryption salt.
const SESSION_COOKIE = "authjs.session-token";
const firstLine = error => String(error?.message ?? error).split("\n")[0];
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function freePort() {
  const server = createServer();
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  return port;
}

const sessionCookie = async (token, secret) => `${SESSION_COOKIE}=${await encode({ token, secret, salt: SESSION_COOKIE })}`;

function startApp({ workspace, env, port, logFile }) {
  const child = spawn(process.execPath, [next, "start", "--hostname", "127.0.0.1", "--port", String(port)],
    { cwd: workspace, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  const log = createWriteStream(logFile, { flags: "a" });
  child.stdout.pipe(log);
  child.stderr.pipe(log);
  return { child, group: ownedProcessGroup(child.pid), url: `http://127.0.0.1:${port}` };
}

async function appReady(app, interrupted) {
  for (let attempt = 0; attempt < 120 && !interrupted() && app.child.exitCode === null; attempt++) {
    try {
      if ((await fetch(`${app.url}/signin`, { signal: AbortSignal.timeout(2000) })).ok) return;
    } catch { /* still starting */ }
    await delay(500);
  }
  throw new Error("The production server did not become ready; see server.log");
}

/** Drops the check's own database, and nothing else. */
async function dropCheckDatabase(uri) {
  const database = validateProdCheckMongo(uri);
  const connection = await mongoose.createConnection(uri, { serverSelectionTimeoutMS: 10000 }).asPromise();
  try {
    if (connection.name !== database) throw new Error("Refusing to drop a database the check does not own");
    await connection.dropDatabase();
  } finally {
    await connection.close();
  }
}

async function run(options) {
  assertLocalContext();
  if (process.platform === "win32") throw new Error("The production check needs POSIX process groups; use Linux or macOS");
  const uri = checkDatabase(process.env.MONGODB_TEST_URI, randomBytes(8).toString("hex"));
  const out = path.resolve(options.out);
  await mkdir(out, { recursive: true });
  const results = [];
  const check = (name, passed, detail = "") => {
    results.push({ name, passed: Boolean(passed), detail });
    console.log(`${passed ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
  };
  let app, workspace, failure, commit;
  let interrupted = false;
  const cleanupErrors = [];
  const stopApp = async () => {
    if (app) cleanupErrors.push(...await cleanupRuntime({ child: app.child, group: app.group, timeoutMs: 8000 }));
    app = undefined;
  };
  const stop = () => { interrupted = true; void stopApp(); };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  try {
    commit = (await execute("git", ["rev-parse", `${options.commit}^{commit}`], { cwd: root })).stdout.trim();
    // The committed tree, not the working tree: what a deployment of this commit would build.
    workspace = await mkdtemp(path.join(tmpdir(), "agency-prod-check-"));
    await execute("bash", ["-c", 'set -o pipefail; git -C "$1" archive "$2" | tar -x -C "$3"', "prod-check", root, commit, workspace]);
    await symlink(path.join(root, "node_modules"), path.join(workspace, "node_modules"), "dir");
    const port = await freePort();
    const secret = randomBytes(32).toString("hex");
    const env = prodEnvironment({ uri, port, secret, fontMock: path.join(root, "scripts/workflow-demo/fonts.cjs") });

    const started = Date.now();
    const build = await execute(process.execPath, [next, "build"], { cwd: workspace, env, maxBuffer: 64 * 1024 * 1024 }).catch(error => error);
    const buildOutput = `${build.stdout ?? ""}${build.stderr ?? ""}`;
    await writeFile(path.join(out, "build.log"), buildOutput);
    check("next build succeeds", !build.code && !build.signal, `${Math.round((Date.now() - started) / 1000)} s`);
    if (build.code || build.signal) throw new Error("The production build failed; see build.log");
    const routes = parseRouteTable(buildOutput);
    const problems = routeTableProblems(routes);
    check("every API route, dashboard page and portal page is rendered per request", problems.length === 0,
      problems.length ? problems.join("; ") : `${routes.filter(route => route.kind === "dynamic").length} of ${routes.length} routes`);

    // Only `next dev` loads the demo passwords, so no file a deployment carries may contain one.
    const credentialsSource = await readFile(path.join(workspace, "src/lib/demo/demo-credentials.ts"), "utf8");
    const built = path.join(workspace, ".next");
    const deployed = [...new Set([...await filesUnder(built, ["server", "static"]), ...await tracedAppFiles(built)])];
    const withPassword = (await filesContaining(deployed, Object.values(parseSeedPasswords(credentialsSource))))
      .map(file => path.relative(workspace, file)).sort();
    check("no seed password is in .next/server, .next/static or the app files the traces deploy", withPassword.length === 0,
      `${withPassword.length} of ${deployed.length} files${withPassword.length ? `, such as ${withPassword.slice(0, 3).join(", ")}` : ""}`);

    const seedAdmin = parseSeedAdmin(await readFile(path.join(workspace, "src/lib/auth/seed-users.ts"), "utf8"), credentialsSource);
    const cookies = {
      listed: await sessionCookie(githubToken(LISTED_ACCOUNT), secret),
      unlisted: await sessionCookie(githubToken(UNLISTED_ACCOUNT), secret),
      demo: await sessionCookie(demoToken(seedAdmin), secret),
      otherSecret: await sessionCookie(githubToken(LISTED_ACCOUNT), randomBytes(32).toString("hex")),
    };
    const clientName = `Production check ${randomBytes(4).toString("hex")}`;
    const logFile = path.join(out, "server.log");
    const serve = async () => {
      app = startApp({ workspace, env, port, logFile });
      await appReady(app, () => interrupted);
      const { url } = app;
      return (target, init = {}) => fetch(`${url}${target}`, { redirect: "manual", signal: AbortSignal.timeout(20000), ...init });
    };

    let get = await serve();
    check("next start serves", true);
    await signedOutChecks({ get, check, url: app.url, seedAdmin });
    await refusedSessionChecks({ get, check, cookies });
    await signedInChecks({ get, check, cookie: cookies.listed, clientName });
    await stopApp();
    if (interrupted) throw new Error("Interrupted");
    get = await serve();
    await afterRestartChecks({ get, check, cookie: cookies.listed, clientName });
    await stopApp();

    const unexpected = unexpectedLogLines(await readFile(logFile, "utf8"));
    check("the server logged no error or warning the check did not provoke itself", unexpected.length === 0, unexpected.slice(0, 3).join(" | ").slice(0, 300));
    if (interrupted) throw new Error("Interrupted");
  } catch (error) {
    failure = interrupted ? "Interrupted" : firstLine(error);
  } finally {
    await stopApp().catch(error => cleanupErrors.push(firstLine(error)));
    await bounded("Database drop", () => dropCheckDatabase(uri), 20000).catch(error => cleanupErrors.push(`Database drop: ${firstLine(error)}`));
    if (workspace) await rm(workspace, { recursive: true, force: true }).catch(error => cleanupErrors.push(`Workspace removal: ${firstLine(error)}`));
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }

  const failed = results.filter(result => !result.passed);
  await writeFile(path.join(out, "results.json"), JSON.stringify({
    commit: commit ?? null, finishedAt: new Date().toISOString(), failure: failure ?? null, cleanupErrors, results,
  }, null, 1));
  if (cleanupErrors.length) console.error("Cleanup incomplete:", cleanupErrors.join("; "));
  if (failure) console.error(`The check did not finish: ${failure}`);
  console.log(`\n${results.length - failed.length} of ${results.length} checks passed at ${commit ?? options.commit}. Results: ${path.join(out, "results.json")}`);
  return !failure && !failed.length && !cleanupErrors.length;
}

process.exitCode = await run(parseProdCheckArgs(process.argv.slice(2))) ? 0 : 1;
