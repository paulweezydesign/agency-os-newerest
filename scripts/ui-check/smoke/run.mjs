import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import mongoose from "mongoose";
import { chromium } from "playwright";
import { assertLocalContext } from "../../workflow-demo/config.mjs";
import { bounded, browserLaunchOptions, cleanupRuntime } from "../../workflow-demo/lifecycle.mjs";
import { appReady, copyWorkspace, dropCheckDatabase, freePort, startApp } from "../app.mjs";
import { checkDatabases, checkEnvironment, parseSeedUsers } from "../config.mjs";
import {
  checkAccess, checkApprovalQueue, checkChat, checkClientAfterRestart, checkClientCreated, checkDryRunApproval,
  checkPipeline, checkProjectAndTasks, checkTheme, openSession,
} from "./checks.mjs";
import { DEV_SERVER_REQUESTS, classifyBlocked, createResults, parseLeadThresholds, parseSmokeArgs, readNetLog } from "./results.mjs";

const execute = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../../..");
const guard = path.join(here, "net-guard.cjs");
const firstLine = error => String(error?.message ?? error).split("\n")[0];

async function run(options) {
  assertLocalContext();
  if (process.platform === "win32") throw new Error("The smoke test needs POSIX process groups; use Linux or macOS");
  const id = randomBytes(8).toString("hex");
  const { uri, pilotUri } = checkDatabases(process.env.MONGODB_TEST_URI, id);
  const out = path.resolve(options.out);
  const netLog = path.join(out, "server-network.jsonl");
  await mkdir(path.join(out, "screenshots"), { recursive: true });
  await rm(netLog, { force: true });
  const seed = parseSeedUsers(await readFile(path.join(root, "src/lib/auth/seed-users.ts"), "utf8"),
    await readFile(path.join(root, "src/lib/demo/demo-credentials.ts"), "utf8"));
  const thresholds = parseLeadThresholds(await readFile(path.join(root, "src/lib/client-pipeline/client-pipeline-service.ts"), "utf8"));
  const secret = randomBytes(32).toString("hex");
  const results = createResults();
  const meta = { startedAt: new Date().toISOString(), thresholds };
  const screenshots = [];
  const cleanupErrors = [];
  let browser, app, workspace, database, failure;
  let starts = 0;
  let interrupted = false;
  const stop = () => { interrupted = true; void browser?.close().catch(() => undefined); };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);

  const netEntries = async () => readNetLog(await readFile(netLog, "utf8").catch(() => ""));
  let blocked = [];
  const ctx = {
    seed, thresholds, data: {}, sessions: [], url: undefined, browser: undefined,
    // Connections the app tried; next dev's own are reported once, at the end.
    netBlocked: () => classifyBlocked(blocked).app,
    // The guard must be in the process that serves requests (Next's start-server) of the app running now.
    guarded: () => ctx.serverGuarded,
    audit: filter => database.collection("agentactionlogs").find(filter).sort({ timestamp: 1 }).toArray(),
    check({ page, ...result }) {
      const entry = results.record(result);
      if (!entry.pass && page) {
        entry.screenshot = path.join("screenshots", `${entry.id.replace(/[^a-z0-9.-]/gi, "-")}.png`);
        screenshots.push(page.screenshot({ path: path.join(out, entry.screenshot), fullPage: true }).catch(() => undefined));
      }
    },
  };
  // Reads the guard's log before each check so ctx.netBlocked() is current; a group that throws is one FAIL line.
  const group = async (id, name, action) => {
    if (interrupted) return undefined;
    blocked = (await netEntries()).blocked;
    try {
      return await action();
    } catch (error) {
      const page = ctx.sessions.at(-1)?.context.pages()[0];
      ctx.check({ id, name: `${name} did not finish`, expected: "every step to finish", seen: firstLine(error), pass: false, page });
      return undefined;
    } finally {
      blocked = (await netEntries()).blocked;
    }
  };

  const startLocalApp = async profile => {
    const port = await freePort();
    const env = {
      ...checkEnvironment({ uri, pilotUri, port, secret, fontMock: path.join(root, "scripts/workflow-demo/fonts.cjs"), profile }),
      NODE_OPTIONS: `--require=${guard}`, SMOKE_NET_LOG: netLog,
    };
    const startedAt = new Date().toISOString();
    app = startApp({ root, workspace, env, port, logFile: path.join(out, `server-${++starts}-${profile}.log`) });
    await appReady(app, () => interrupted);
    ctx.url = app.url;
    const { loaded } = await netEntries();
    ctx.serverGuarded = loaded.some(entry => entry.at >= startedAt && entry.argv.some(arg => arg.endsWith("start-server.js")));
    ctx.check({
      id: `0.${starts}`, name: `The ${profile} app started on loopback with the network guard in its server process`,
      expected: "the guard loaded into next dev's start-server process",
      seen: { url: app.url, guardedProcesses: loaded.filter(entry => entry.at >= startedAt).map(entry => `${entry.pid} ${entry.argv.map(arg => path.basename(arg)).join(" ")}`) },
      pass: ctx.serverGuarded,
    });
    console.log(`App ready (${profile}) at ${app.url}`);
  };
  const browserEvents = [];
  const stopLocalApp = async () => {
    // A failure's screenshot must be taken before its page closes.
    await Promise.all(screenshots);
    for (const { context, events } of ctx.sessions.splice(0)) {
      browserEvents.push(...events.take());
      await context.close().catch(() => undefined);
    }
    const errors = app ? await cleanupRuntime({ child: app.child, group: app.group }) : [];
    cleanupErrors.push(...errors);
    app = undefined;
    return errors;
  };

  try {
    const [{ stdout: commit }, { stdout: status }] = await Promise.all([
      execute("git", ["rev-parse", "--short", "HEAD"], { cwd: root }),
      execute("git", ["status", "--porcelain=v1"], { cwd: root }),
    ]);
    Object.assign(meta, { commit: commit.trim(), dirty: Boolean(status.trim()) });
    workspace = await copyWorkspace(root);
    browser = ctx.browser = await chromium.launch({ ...browserLaunchOptions(options), handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false });
    meta.browser = `Chromium ${browser.version()}`;
    const connection = await mongoose.createConnection(uri, { serverSelectionTimeoutMS: 10000 }).asPromise();
    database = connection.db;
    ctx.closeDatabase = () => connection.close();

    await startLocalApp("standard");
    const firstOperator = await group("1", "Sign-in and access", () => checkAccess(ctx));
    if (firstOperator) await group("2", "Client created", () => checkClientCreated(ctx, firstOperator));
    const previous = app.child.pid;
    const stopErrors = await stopLocalApp();
    if (interrupted) throw new Error("Interrupted");
    await startLocalApp("standard");
    ctx.check({
      id: "2.restart", name: "The app process was stopped and started again on the same database",
      expected: "the old process group gone and a new server process", seen: { stopped: stopErrors.length ? stopErrors : "yes", before: previous, after: app.child.pid },
      pass: !stopErrors.length && app.child.pid !== previous,
    });
    const operator = await group("2", "Sign in after the restart", () => openSession(ctx, seed.operator));
    if (operator) {
      if (ctx.data.clientId) await group("2", "Client after restart", () => checkClientAfterRestart(ctx, operator));
      if (ctx.data.clientId) await group("3", "Project and Tasks", () => checkProjectAndTasks(ctx, operator));
      await group("4", "Lead score and the pipeline", () => checkPipeline(ctx, operator));
      await group("5", "Approval queue", () => checkApprovalQueue(ctx, operator));
      await group("6", "Theme", () => checkTheme(ctx));
      await group("7", "Project Manager chat", () => checkChat(ctx, operator));
    }
    await stopLocalApp();
    if (interrupted) throw new Error("Interrupted");

    await startLocalApp("dry-run");
    const dryRunOperator = await group("5", "Sign in with the dry-run workflow on", () => openSession(ctx, seed.operator));
    if (dryRunOperator) await group("5", "Dry-run approval", () => checkDryRunApproval(ctx, dryRunOperator));
    await stopLocalApp();

    const { app: appBlocked, devServer } = classifyBlocked((await netEntries()).blocked);
    ctx.check({
      id: "8.1", name: "Over the whole run the app's server tried no request to a host other than loopback",
      expected: { app: [] },
      seen: { app: appBlocked.map(entry => `${entry.host}:${entry.port}`), refusedFromNextDevItself: devServer.map(entry => `${entry.host}: ${DEV_SERVER_REQUESTS[entry.host]}`) },
      pass: !appBlocked.length,
    });
    const refused = browserEvents.filter(event => event.kind === "external-request");
    ctx.check({
      id: "8.2", name: "Over the whole run the pages asked for nothing outside the local app",
      expected: [], seen: refused.map(event => event.url), pass: !refused.length,
    });
    if (interrupted) throw new Error("Interrupted");
  } catch (error) {
    failure = interrupted ? "Interrupted" : firstLine(error);
  } finally {
    await stopLocalApp().catch(error => cleanupErrors.push(firstLine(error)));
    cleanupErrors.push(...await cleanupRuntime({ browser }));
    await ctx.closeDatabase?.().catch(error => cleanupErrors.push(`Database connection: ${firstLine(error)}`));
    for (const target of [uri, pilotUri]) {
      await bounded("Database drop", () => dropCheckDatabase(target), 20000).catch(error => cleanupErrors.push(`Database drop: ${firstLine(error)}`));
    }
    if (workspace) await rm(workspace, { recursive: true, force: true }).catch(error => cleanupErrors.push(`Workspace removal: ${firstLine(error)}`));
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }

  const net = await netEntries();
  Object.assign(meta, { finishedAt: new Date().toISOString(), failure: failure ?? null, cleanupErrors });
  await writeFile(path.join(out, "results.json"), JSON.stringify({ meta, checks: results.checks, serverNetwork: net, browserEvents }, null, 1));
  if (cleanupErrors.length) console.error("Cleanup incomplete:", cleanupErrors.join("; "));
  if (failure) console.error(`The smoke test did not finish: ${failure}`);
  console.log(`${results.checks.length} checks, ${results.failed} failed. Results: ${path.join(out, "results.json")}`);
  return !failure && !results.failed && !cleanupErrors.length;
}

process.exitCode = await run(parseSmokeArgs(process.argv.slice(2))) ? 0 : 1;
