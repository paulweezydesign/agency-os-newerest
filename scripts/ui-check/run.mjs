import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { chromium } from "playwright";
import { assertLocalContext } from "../workflow-demo/config.mjs";
import { bounded, browserLaunchOptions, cleanupRuntime } from "../workflow-demo/lifecycle.mjs";
import { appReady, copyWorkspace, dropCheckDatabase, freePort, startApp } from "./app.mjs";
import { PROFILES, VIEWPORTS, checkDatabases, checkEnvironment, parseCheckArgs, parseSeedUsers, selectStates } from "./config.mjs";
import { checkPage } from "./page-check.mjs";
import { attachSources, groupProblems, problemsOf, renderSummary } from "./report.mjs";
import { selfTest } from "./self-test.mjs";
import { createWorld, hydrated } from "./session.mjs";
import { createSourceIndex } from "./source.mjs";
import { NOT_COVERED, STATES } from "./states.mjs";

const execute = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const firstLine = error => String(error?.message ?? error).split("\n")[0];

// Opens one page state and checks it in every theme and viewport asked for.
async function checkState({ state, world, options, out }) {
  const { page, events } = await world.session(state.as);
  await page.setViewportSize(VIEWPORTS.desktop);
  events.take();
  const open = () => page.goto(world.url + (typeof state.path === "function" ? state.path(world) : state.path));
  // The development server once took over a minute to answer a page it had already
  // compiled. One more try rides that out.
  await open().catch(error => (/Timeout/.test(error.message) ? open() : Promise.reject(error)));
  await hydrated(page);
  await state.act?.(page, world);
  await state.ready(page, world).first().waitFor();
  await events.settled();
  const whileOpening = events.take();
  const expected = event => ({ ...event, expected: (state.expects ?? []).some(part => event.url.includes(part)) });
  const entries = [];
  for (const viewport of options.viewports) {
    for (const theme of options.themes) {
      const screenshot = path.join("screenshots", `${state.name}--${theme}--${viewport}.png`);
      const entry = await checkPage(page, { theme, viewport, screenshot: path.join(out, screenshot) });
      entries.push({ state: state.name, ...entry, screenshot, console: [...whileOpening, ...events.take()].map(expected) });
    }
  }
  return entries;
}

async function run(options) {
  assertLocalContext();
  if (process.platform === "win32") throw new Error("The UI check needs POSIX process groups; use Linux or macOS");
  const selected = selectStates(STATES, options.only);
  const id = randomBytes(8).toString("hex");
  const { uri, pilotUri } = checkDatabases(process.env.MONGODB_TEST_URI, id);
  const out = path.resolve(options.out);
  await mkdir(path.join(out, "screenshots"), { recursive: true });
  const seed = parseSeedUsers(await readFile(path.join(root, "src/lib/auth/seed-users.ts"), "utf8"),
    await readFile(path.join(root, "src/lib/demo/demo-credentials.ts"), "utf8"));
  const report = {
    meta: { startedAt: new Date().toISOString(), themes: options.themes, viewports: options.viewports, only: options.only ?? null },
    entries: [], failed: [], notCovered: NOT_COVERED,
  };
  let browser, app, world, workspace, failure;
  let interrupted = false;
  // Closing the browser makes whatever step is running fail, and the run falls through to the cleanup below.
  const stop = () => { interrupted = true; void browser?.close().catch(() => undefined); };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  const cleanupErrors = [];
  const stopApp = async () => {
    await world?.close().catch(() => undefined);
    if (app) cleanupErrors.push(...await cleanupRuntime({ child: app.child, group: app.group }));
    world = app = undefined;
  };
  try {
    const [{ stdout: commit }, { stdout: status }] = await Promise.all([
      execute("git", ["rev-parse", "--short", "HEAD"], { cwd: root }),
      execute("git", ["status", "--porcelain=v1"], { cwd: root }),
    ]);
    Object.assign(report.meta, { commit: commit.trim(), dirty: Boolean(status.trim()) });
    workspace = await copyWorkspace(root);
    // Playwright's own signal handlers would exit the process before the cleanup below.
    browser = await chromium.launch({ ...browserLaunchOptions(options), handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false });
    report.meta.browser = `Chromium ${browser.version()}`;
    for (const profile of Object.keys(PROFILES)) {
      const states = STATES.filter(state => (state.profile ?? "standard") === profile);
      const wanted = states.filter(state => selected.includes(state));
      if (!wanted.length || interrupted) continue;
      const port = await freePort();
      const env = checkEnvironment({ uri, pilotUri, port, secret: randomBytes(32).toString("hex"), fontMock: path.join(root, "scripts/workflow-demo/fonts.cjs"), profile });
      app = startApp({ root, workspace, env, port, logFile: path.join(out, `server-${profile}.log`) });
      await appReady(app, () => interrupted);
      console.log(`App ready (${profile} profile) at ${app.url}`);
      world = createWorld({ browser, url: app.url, seed });
      // Setups run for every state up to the last one wanted, so the data is the same with and without --only.
      for (const state of states.slice(0, states.indexOf(wanted.at(-1)) + 1)) {
        if (interrupted) break;
        try {
          await state.setup?.(world);
          if (!wanted.includes(state)) continue;
          const entries = await checkState({ state, world, options, out });
          report.entries.push(...entries);
          console.log(`checked ${state.name}: ${entries.reduce((sum, entry) => sum + problemsOf(entry).length, 0)} findings in ${entries.length} page checks`);
        } catch (error) {
          if (interrupted) break;
          report.failed.push({ state: state.name, error: firstLine(error) });
          console.error(`FAILED ${state.name}: ${firstLine(error)}`);
          await world.session(state.as)
            .then(({ page }) => page.screenshot({ path: path.join(out, "screenshots", `${state.name}--failed.png`), fullPage: true }))
            .catch(() => undefined);
        }
      }
      await stopApp();
    }
    if (interrupted) throw new Error("Interrupted");
  } catch (error) {
    failure = interrupted ? "Interrupted" : firstLine(error);
  } finally {
    await stopApp().catch(error => cleanupErrors.push(firstLine(error)));
    cleanupErrors.push(...await cleanupRuntime({ browser }));
    for (const database of [uri, pilotUri]) {
      await bounded("Database drop", () => dropCheckDatabase(database), 20000).catch(error => cleanupErrors.push(`Database drop: ${firstLine(error)}`));
    }
    if (workspace) await rm(workspace, { recursive: true, force: true }).catch(error => cleanupErrors.push(`Workspace removal: ${firstLine(error)}`));
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }

  const groups = attachSources(groupProblems(report.entries), await createSourceIndex(root));
  Object.assign(report.meta, { finishedAt: new Date().toISOString(), axe: report.entries[0]?.axe.version ?? null, failure: failure ?? null, cleanupErrors });
  await writeFile(path.join(out, "report.json"), JSON.stringify({ ...report, groups }, null, 1));
  await writeFile(path.join(out, "summary.md"), renderSummary({ ...report, groups }));

  if (cleanupErrors.length) console.error("Cleanup incomplete:", cleanupErrors.join("; "));
  if (failure) console.error(`The check did not finish: ${failure}`);
  console.log(`${report.entries.length} page checks, ${groups.length} unique findings, ${report.failed.length} page states failed to open. Report: ${path.join(out, "summary.md")}`);
  // Findings do not fail the run. A state that could not be opened or a failed cleanup does.
  return !failure && !report.failed.length && !cleanupErrors.length;
}

const options = parseCheckArgs(process.argv.slice(2));
process.exitCode = await (options.selfTest ? selfTest(options) : run(options)) ? 0 : 1;
