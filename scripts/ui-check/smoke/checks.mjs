import { watchPage } from "../checks/console.mjs";
import { themeButton } from "../page-check.mjs";
import { hydrated } from "../session.mjs";
import { pipelineCases } from "./results.mjs";

// The checks of the "Minimum functional acceptance" list in docs/release-v1.md,
// each through the app's own pages and API. Every value a check records is
// what the app showed or answered; nothing is read from the app's code.

const CLIENT = { name: "Smoke Example Client", contactEmail: "smoke-client@example.test" };
const PIPELINE_CLIENT = { name: "Smoke Pipeline Example", contactEmail: "smoke-pipeline@example.test" };
const DRY_RUN_CLIENT = { name: "Smoke Dry Run Example", contactEmail: "smoke-dry-run@example.test" };
const PROJECT = { name: "Smoke website rebuild", budget: "5000", timelineStart: "2027-02-01", timelineEnd: "2027-04-30" };
const TASK = { title: "Draft the home page copy", description: "Three short sections.", assignee: "writer@agency.test" };
const NEW_ASSIGNEE = "designer@agency.test";

const pathOf = page => new URL(page.url()).pathname;
const isDark = page => page.evaluate(() => document.documentElement.classList.contains("dark"));
const themeName = async page => (await isDark(page) ? "dark" : "light");
const formWith = (page, button) => page.locator("form").filter({ has: page.getByRole("button", { name: button }) });
const sameMembers = (left, right) => JSON.stringify([...left].sort()) === JSON.stringify([...right].sort());

/** A fresh browser context, signed in as `user` or as nobody, with requests to other origins refused. */
export async function openSession(ctx, user) {
  const context = await ctx.browser.newContext();
  const page = await context.newPage();
  page.setDefaultTimeout(60000);
  const events = await watchPage(page, ctx.url);
  ctx.sessions.push({ context, events });
  if (user) {
    await submitSignIn(ctx, page, user);
    await page.waitForURL(target => !target.pathname.startsWith("/signin"));
    await hydrated(page);
    await page.waitForLoadState("networkidle");
  }
  const api = async (method, path, data, headers) => {
    const response = await context.request.fetch(ctx.url + path, { method, data, headers, maxRedirects: 0, failOnStatusCode: false });
    const text = await response.text();
    let body = text;
    try { body = JSON.parse(text); } catch { /* not JSON */ }
    return { status: response.status(), body, location: response.headers().location ?? null };
  };
  return { context, page, events, api };
}

async function submitSignIn(ctx, page, user) {
  await page.goto(`${ctx.url}/signin`);
  await hydrated(page);
  await page.locator('input[name="email"]').fill(user.email);
  await page.locator('input[name="password"]').fill(user.password);
  await page.locator('form:has(input[name="password"]) button[type="submit"]').click();
}

const gatesOf = async (session, match) => {
  const listed = await session.api("GET", "/api/policy-gates?pendingOnly=false");
  if (listed.status !== 200) throw new Error(`GET /api/policy-gates answered ${listed.status}`);
  return listed.body.filter(match);
};
const gateById = async (session, id) => (await gatesOf(session, gate => gate.id === id))[0];
const gateSummary = gate => gate && {
  status: gate.status, effectRan: gate.effectRan, effectStatus: gate.effectStatus ?? null,
  effectReference: gate.effectReference ?? null, dryRun: gate.dryRun ?? false, effectReceipt: gate.effectReceipt ?? null,
};
const decide = (session, id, decision) => session.api("POST", `/api/policy-gates/${id}/decision`, { decision });
const auditFor = (ctx, gateId) => ctx.audit({ "input.gateId": gateId });
const toolCount = (entries, tool) => entries.filter(entry => entry.toolName === tool).length;

/** 1. Sign-in and access. */
export async function checkAccess(ctx) {
  const { operator, client } = ctx.seed;
  const visitor = await openSession(ctx);

  await submitSignIn(ctx, visitor.page, { email: operator.email, password: "not-the-password" });
  const alert = visitor.page.getByRole("alert").filter({ hasText: /\S/ });
  const alertText = await alert.first().waitFor({ timeout: 30000 }).then(() => alert.first().innerText(), () => null);
  ctx.check({
    id: "1.1", name: "A wrong password is refused with a message", page: visitor.page,
    expected: "an alert on /signin, and no session",
    seen: { path: pathOf(visitor.page), alert: alertText },
    pass: alertText && pathOf(visitor.page) === "/signin",
  });

  await visitor.page.goto(`${ctx.url}/dashboard/clients`);
  const redirected = new URL(visitor.page.url());
  ctx.check({
    id: "1.2", name: "Signed out, a dashboard page redirects to sign-in", page: visitor.page,
    expected: "/signin?callbackUrl=/dashboard/clients",
    seen: `${redirected.pathname}${redirected.search}`,
    pass: redirected.pathname === "/signin" && redirected.searchParams.get("callbackUrl") === "/dashboard/clients",
  });

  const anonymous = [await visitor.api("GET", "/api/clients"), await visitor.api("POST", "/api/clients", CLIENT)];
  ctx.check({
    id: "1.3", name: "Signed out, operator API routes answer 401",
    expected: ["GET /api/clients 401", "POST /api/clients 401"],
    seen: [`GET /api/clients ${anonymous[0].status}`, `POST /api/clients ${anonymous[1].status}`],
    pass: anonymous.every(answer => answer.status === 401),
  });

  const signedIn = await openSession(ctx, operator);
  const heading = await signedIn.page.getByRole("heading", { level: 1 }).first().innerText().catch(() => null);
  ctx.check({
    id: "1.4", name: "The seed operator signs in and lands on the dashboard", page: signedIn.page,
    expected: "/dashboard with the heading Dashboard",
    seen: { path: pathOf(signedIn.page), heading },
    pass: pathOf(signedIn.page) === "/dashboard" && heading === "Dashboard",
  });

  const portal = await openSession(ctx, client);
  const afterSignIn = portal.page.url();
  await portal.page.goto(`${ctx.url}/dashboard`);
  await portal.page.waitForLoadState("networkidle");
  ctx.check({
    id: "1.5", name: "The seed client cannot open the dashboard", page: portal.page,
    expected: "a page other than /dashboard",
    seen: portal.page.url(),
    pass: !pathOf(portal.page).startsWith("/dashboard"),
  });
  // The redirect itself, as a page load and as the in-app navigation after sign-in (an RSC request) ask for it.
  const redirects = {
    page: (await portal.api("GET", "/dashboard")).location,
    navigation: (await portal.api("GET", "/dashboard", undefined, { RSC: "1" })).location,
  };
  const portalUrl = `${ctx.url}/portal`;
  ctx.check({
    id: "1.7", name: "The seed client is sent to the portal on the origin it asked", page: portal.page,
    expected: { afterSignIn: portalUrl, redirects: { page: portalUrl, navigation: portalUrl } },
    seen: { afterSignIn, redirects },
    pass: afterSignIn === portalUrl && redirects.page === portalUrl && redirects.navigation === portalUrl,
  });

  const forbidden = [await portal.api("GET", "/api/clients"), await portal.api("GET", "/api/policy-gates")];
  ctx.check({
    id: "1.6", name: "The seed client gets 403 from operator API routes",
    expected: ["GET /api/clients 403", "GET /api/policy-gates 403"],
    seen: [`GET /api/clients ${forbidden[0].status}`, `GET /api/policy-gates ${forbidden[1].status}`],
    pass: forbidden.every(answer => answer.status === 403),
  });
  return signedIn;
}

/** 2a. A Client with a name and a contact email is created through the form and listed. */
export async function checkClientCreated(ctx, operator) {
  const { page } = operator;
  await page.goto(`${ctx.url}/dashboard/clients`);
  await hydrated(page);
  const form = formWith(page, "Create client");
  await form.getByLabel("Client name").fill(CLIENT.name);
  await form.getByLabel("Contact email (optional)").fill(CLIENT.contactEmail);
  await form.getByRole("button", { name: "Create client" }).click();
  await page.waitForURL(/\/dashboard\/clients\/[a-f0-9]{24}$/);
  ctx.data.clientId = pathOf(page).split("/").at(-1);
  const shown = await clientShown(ctx, operator);
  ctx.check({
    id: "2.1", name: "A Client with a name and a contact email is created", page,
    expected: CLIENT, seen: shown.detail,
    pass: shown.detail.name === CLIENT.name && shown.detail.contactEmail === CLIENT.contactEmail,
  });
  ctx.check({
    id: "2.2", name: "The new Client appears in the list", page,
    expected: `a link to ${CLIENT.name}`, seen: shown.listed ? "listed" : "not listed", pass: shown.listed,
  });
}

/** What the Client's page, the list and the API show for the Client of 2a. */
async function clientShown(ctx, operator) {
  const { page, api } = operator;
  await page.goto(`${ctx.url}/dashboard/clients/${ctx.data.clientId}`);
  const name = await page.getByRole("heading", { level: 1 }).innerText();
  const contactEmail = await page.getByText("Contact", { exact: true }).locator("xpath=following-sibling::p[1]").innerText();
  const stored = await api("GET", `/api/clients/${ctx.data.clientId}`);
  await page.goto(`${ctx.url}/dashboard/clients`);
  const listed = await page.getByRole("link", { name: CLIENT.name, exact: true }).count() === 1;
  return { detail: { name, contactEmail }, listed, stored: { status: stored.status, name: stored.body?.name, contactEmail: stored.body?.contactEmail } };
}

/** 2b. After the app was stopped and started again on the same database. */
export async function checkClientAfterRestart(ctx, operator) {
  const shown = await clientShown(ctx, operator);
  ctx.check({
    id: "2.3", name: "After a restart on the same database the Client is listed with the same values", page: operator.page,
    expected: { listed: true, detail: CLIENT, api: { status: 200, ...CLIENT } },
    seen: { listed: shown.listed, detail: shown.detail, api: shown.stored },
    pass: shown.listed && shown.detail.name === CLIENT.name && shown.detail.contactEmail === CLIENT.contactEmail
      && shown.stored.status === 200 && shown.stored.name === CLIENT.name && shown.stored.contactEmail === CLIENT.contactEmail,
  });
}

/** 3. A Project under the Client, a Task on it, its status and assignee changed, each in the audit log. */
export async function checkProjectAndTasks(ctx, operator) {
  const { page, api } = operator;
  await page.goto(`${ctx.url}/dashboard/clients/${ctx.data.clientId}`);
  await hydrated(page);
  const projectForm = formWith(page, "Create project");
  // First an end date before the start: the browser lets it through and the server refuses it.
  const earlyEnd = "2027-01-15";
  await projectForm.getByLabel("Name").fill(PROJECT.name);
  await projectForm.getByLabel("Budget").fill(PROJECT.budget);
  await projectForm.getByLabel("Timeline start").fill(PROJECT.timelineStart);
  await projectForm.getByLabel("Timeline end").fill(earlyEnd);
  await projectForm.getByRole("button", { name: "Create project" }).click();
  await projectForm.getByRole("alert").waitFor();
  const endField = projectForm.getByLabel("Timeline end");
  const refused = {
    alert: (await projectForm.getByRole("alert").innerText()).trim(),
    endInvalid: await endField.getAttribute("aria-invalid"),
    endDescription: await endField.evaluate(field =>
      (field.getAttribute("aria-describedby") ?? "").split(" ").map(id => document.getElementById(id)?.textContent ?? "").join(" ").trim()),
    otherInvalid: await projectForm.locator('[aria-invalid="true"]').count(),
    focused: await endField.evaluate(field => field === document.activeElement),
    kept: [
      await projectForm.getByLabel("Name").inputValue(),
      await projectForm.getByLabel("Budget").inputValue(),
      await projectForm.getByLabel("Timeline start").inputValue(),
      await endField.inputValue(),
    ],
    url: pathOf(page),
  };
  const refusedExpected = {
    alert: "Nothing was saved: one field needs a change.",
    endInvalid: "true",
    endDescription: "The end date must be on or after the start date.",
    otherInvalid: 1,
    focused: true,
    kept: [PROJECT.name, PROJECT.budget, PROJECT.timelineStart, earlyEnd],
    url: `/dashboard/clients/${ctx.data.clientId}`,
  };
  ctx.check({
    id: "3.0", name: "A Project whose end is before its start is refused, the message sits on Timeline end, and nothing typed is lost", page,
    expected: refusedExpected,
    seen: refused,
    pass: JSON.stringify(refused) === JSON.stringify(refusedExpected),
  });
  await projectForm.getByLabel("Name").fill(PROJECT.name);
  await projectForm.getByLabel("Budget").fill(PROJECT.budget);
  await projectForm.getByLabel("Timeline start").fill(PROJECT.timelineStart);
  await projectForm.getByLabel("Timeline end").fill(PROJECT.timelineEnd);
  await projectForm.getByRole("button", { name: "Create project" }).click();
  await page.waitForURL(/\/dashboard\/projects\/[a-f0-9]{24}$/);
  const projectId = pathOf(page).split("/").at(-1);
  const projectHeading = await page.getByRole("heading", { level: 1 }).innerText();
  await page.goto(`${ctx.url}/dashboard/clients/${ctx.data.clientId}`);
  const projectListed = await page.getByRole("link", { name: PROJECT.name, exact: true }).count() === 1;
  ctx.check({
    id: "3.1", name: "A Project is created under the Client", page,
    expected: { heading: PROJECT.name, listedOnClient: true },
    seen: { heading: projectHeading, listedOnClient: projectListed },
    pass: projectHeading === PROJECT.name && projectListed,
  });
  const projectAudit = (await ctx.audit({ projectId })).filter(entry => !entry.taskId);
  ctx.check({
    id: "3.2", name: "Creating the Project is in the audit log", page,
    expected: "an audit entry for the Project's creation",
    seen: projectAudit.length ? projectAudit.map(entry => entry.toolName) : "no audit entry names the Project",
    pass: projectAudit.length > 0,
  });

  await page.goto(`${ctx.url}/dashboard/projects/${projectId}`);
  await hydrated(page);
  const taskForm = formWith(page, "Add task");
  await taskForm.getByLabel("Title").fill(TASK.title);
  await taskForm.getByLabel("Description").fill(TASK.description);
  await taskForm.getByLabel("Assignee").fill(TASK.assignee);
  await taskForm.getByRole("button", { name: "Add task" }).click();
  const card = () => page.getByRole("listitem").filter({ has: page.getByText(TASK.title, { exact: true }) });
  await card().waitFor();
  const listed = await api("GET", `/api/projects/${projectId}/tasks`);
  const task = (listed.body ?? []).find(item => item.title === TASK.title);
  ctx.check({
    id: "3.3", name: "A Task is created on the Project", page,
    expected: { title: TASK.title, status: "todo", assignee: TASK.assignee },
    seen: task ? { title: task.title, status: task.status, assignee: task.assignee } : `GET tasks answered ${listed.status} without the Task`,
    pass: task?.status === "todo" && task.assignee === TASK.assignee,
  });
  if (!task) return;

  await card().getByRole("button", { name: "Move to In progress" }).click();
  const inProgress = page.locator('section:has(> h3:text-is("In progress"))');
  await inProgress.getByText(TASK.title, { exact: true }).waitFor({ timeout: 30000 }).catch(() => undefined);
  const afterMove = (await api("GET", `/api/projects/${projectId}/tasks`)).body.find(item => item.id === task.id);
  const shownInProgress = await inProgress.getByText(TASK.title, { exact: true }).count() === 1;
  ctx.check({
    id: "3.4", name: "The Task's status is changed on the board", page,
    expected: { column: "In progress", status: "in_progress" },
    seen: { inProgressColumn: shownInProgress, status: afterMove?.status },
    pass: shownInProgress && afterMove?.status === "in_progress",
  });

  // The board has no control for the assignee, so it is changed through the app's API.
  const reassigned = await api("PATCH", `/api/tasks/${task.id}`, { assignee: NEW_ASSIGNEE });
  await page.reload();
  const assigneeShown = await card().getByText(`Assignee: ${NEW_ASSIGNEE}`).count() === 1;
  ctx.check({
    id: "3.5", name: "The Task's assignee is changed (PATCH /api/tasks/:id; the board has no control for it)", page,
    expected: { status: 200, assignee: NEW_ASSIGNEE, shownOnBoard: true },
    seen: { status: reassigned.status, assignee: reassigned.body?.assignee, shownOnBoard: assigneeShown },
    pass: reassigned.status === 200 && reassigned.body?.assignee === NEW_ASSIGNEE && assigneeShown,
  });

  const taskAudit = await ctx.audit({ taskId: task.id });
  const seen = taskAudit.map(entry => `${entry.toolName} ${JSON.stringify(entry.input)}`);
  const logged = {
    create: taskAudit.some(entry => entry.toolName === "tasks.create" && entry.input?.title === TASK.title),
    status: taskAudit.some(entry => entry.toolName === "tasks.update" && entry.input?.status === "in_progress"),
    assignee: taskAudit.some(entry => entry.toolName === "tasks.update" && entry.input?.assignee === NEW_ASSIGNEE),
  };
  ctx.check({
    id: "3.6", name: "Creating the Task and changing its status and assignee are in the audit log",
    expected: ["tasks.create", "tasks.update status in_progress", `tasks.update assignee ${NEW_ASSIGNEE}`],
    seen, pass: logged.create && logged.status && logged.assignee,
  });
}

/** 4. The pipeline form with scores on both sides of each threshold. */
export async function checkPipeline(ctx, operator) {
  const { page, api } = operator;
  const created = await api("POST", "/api/clients", PIPELINE_CLIENT);
  if (created.status !== 201) throw new Error(`POST /api/clients answered ${created.status}`);
  const clientId = created.body.id;
  const ofClient = gate => gate.payload?.clientId === clientId;
  ctx.data.pipelineGates = [];
  await page.goto(`${ctx.url}/dashboard/clients/${clientId}`);
  await hydrated(page);
  const form = formWith(page, "Run client pipeline");
  const blockedBefore = ctx.netBlocked().length;
  let last = null;
  for (const { score, refused, stage, queuesEmail } of pipelineCases(ctx.thresholds)) {
    const before = await gatesOf(operator, ofClient);
    await form.getByLabel("Lead score (0–100)").fill(String(score));
    let shown;
    if (refused) {
      // Past the browser's own min/max check, so the app's answer is what shows.
      await form.evaluate(element => { element.noValidate = true; element.requestSubmit(); });
      const error = form.locator("p.text-red-700");
      shown = await error.waitFor({ timeout: 30000 }).then(() => error.innerText(), () => "no message");
    } else {
      await form.getByRole("button", { name: "Run client pipeline" }).click();
      await page.getByText(`${stage} · score ${score}`, { exact: true }).waitFor({ timeout: 30000 }).catch(() => undefined);
    }
    const stored = (await api("GET", `/api/clients/${clientId}`)).body;
    const after = await gatesOf(operator, ofClient);
    const added = after.filter(gate => !before.some(old => old.id === gate.id));
    ctx.data.pipelineGates.push(...added.map(gate => gate.id));
    const summary = { stage: stored.pipelineStage, score: stored.leadScore, gatesQueued: added.length };
    if (refused) {
      ctx.check({
        id: `4.${score}`, name: `Lead score ${score} is refused and the Client keeps its stage`, page,
        expected: { message: "an error message", stage: last?.stage, score: last?.score, gatesQueued: 0 },
        seen: { message: shown, ...summary },
        pass: shown !== "no message" && summary.stage === last?.stage && summary.score === last?.score && !added.length,
      });
      continue;
    }
    const gate = added[0];
    const queuedRight = queuesEmail
      ? added.length === 1 && gate.actionType === "client_email" && gate.status === "pending" && !gate.effectRan && gate.payload.to === PIPELINE_CLIENT.contactEmail
      : added.length === 0;
    const shownStage = await page.getByText(`${stage} · score ${score}`, { exact: true }).count() === 1;
    ctx.check({
      id: `4.${score}`, name: `Lead score ${score} moves the Client to ${stage}${queuesEmail ? " and queues an email for approval" : ""}`, page,
      expected: { stage, score, shownOnPage: true, gatesQueued: queuesEmail ? 1 : 0, ...(queuesEmail ? { gate: "client_email, pending, effect not run" } : {}) },
      seen: { ...summary, shownOnPage: shownStage, ...(gate ? { gate: `${gate.actionType}, ${gate.status}, effectRan ${gate.effectRan}` } : {}) },
      pass: summary.stage === stage && summary.score === score && shownStage && queuedRight,
    });
    last = summary;
  }
  const blocked = ctx.netBlocked().slice(blockedBefore);
  const queued = await gatesOf(operator, ofClient);
  ctx.check({
    id: "4.outbound", name: "The queued emails wait for approval and nothing was sent",
    expected: { allPending: true, effectsRun: 0, serverOutboundAttempts: 0 },
    seen: { allPending: queued.every(gate => gate.status === "pending"), effectsRun: queued.filter(gate => gate.effectRan).length, serverOutboundAttempts: blocked.length },
    pass: queued.length > 0 && queued.every(gate => gate.status === "pending" && !gate.effectRan) && !blocked.length,
  });
}

/** 5a. Deny, approve without a connected provider, and two decisions at once, on the email gates check 4 queued. */
export async function checkApprovalQueue(ctx, operator) {
  const { page } = operator;
  const [denied, refused, raced, racedApprovals] = ctx.data.pipelineGates ?? [];
  if (!racedApprovals) throw new Error("Check 4 did not queue the four email gates this check needs");
  const openGate = async id => {
    await page.goto(`${ctx.url}/dashboard/policy-gates?gateId=${id}#gate-${id}`);
    await hydrated(page);
    return page.locator(`#gate-${id}`);
  };
  const blockedBefore = ctx.netBlocked().length;

  const deniedItem = await openGate(denied);
  await deniedItem.getByRole("button", { name: /^Deny / }).click();
  await deniedItem.filter({ hasText: "denied" }).waitFor({ timeout: 30000 }).catch(() => undefined);
  const deniedGate = await gateById(operator, denied);
  const deniedAudit = await auditFor(ctx, denied);
  ctx.check({
    id: "5.1", name: "Denying a gate records the denial and sends nothing", page,
    expected: { status: "denied", effectRan: false, effectStatus: null, effectReference: null, audit: { "policyGates.deny": 1, "policyGates.approve": 0 } },
    seen: { ...gateSummary(deniedGate), audit: { "policyGates.deny": toolCount(deniedAudit, "policyGates.deny"), "policyGates.approve": toolCount(deniedAudit, "policyGates.approve") } },
    pass: deniedGate?.status === "denied" && !deniedGate.effectRan && !deniedGate.effectReference && [undefined, "idle"].includes(deniedGate.effectStatus)
      && toolCount(deniedAudit, "policyGates.deny") === 1 && toolCount(deniedAudit, "policyGates.approve") === 0,
  });

  const refusedItem = await openGate(refused);
  await refusedItem.getByRole("button", { name: /^Approve / }).click();
  const message = refusedItem.getByRole("alert");
  const messageText = await message.waitFor({ timeout: 30000 }).then(() => message.innerText(), () => null);
  const refusedGate = await gateById(operator, refused);
  const refusedAudit = await auditFor(ctx, refused);
  ctx.check({
    id: "5.2", name: "Approving a client email while email is not connected is refused, says why, and leaves the gate pending", page,
    expected: { message: "says email (Resend) is not connected", status: "pending", effectRan: false, approvals: 0 },
    seen: { message: messageText, status: refusedGate?.status, effectRan: refusedGate?.effectRan, approvals: toolCount(refusedAudit, "policyGates.approve") },
    pass: /not connected/i.test(messageText ?? "") && /resend|email/i.test(messageText ?? "") && refusedGate?.status === "pending"
      && !refusedGate.effectRan && toolCount(refusedAudit, "policyGates.approve") === 0,
  });

  const denials = await Promise.all([decide(operator, raced, "deny"), decide(operator, raced, "deny")]);
  const racedAudit = await auditFor(ctx, raced);
  const racedGate = await gateById(operator, raced);
  ctx.check({
    id: "5.3", name: "Two denials of one gate at the same moment end with one decision",
    expected: { statuses: [200, 409], gate: "denied", "policyGates.deny": 1 },
    seen: { statuses: denials.map(answer => answer.status), answers: denials.map(answer => answer.body?.error ?? answer.body?.status), gate: racedGate?.status, "policyGates.deny": toolCount(racedAudit, "policyGates.deny") },
    pass: sameMembers(denials.map(answer => answer.status), [200, 409]) && racedGate?.status === "denied" && toolCount(racedAudit, "policyGates.deny") === 1,
  });

  const approvals = await Promise.all([decide(operator, racedApprovals, "approve"), decide(operator, racedApprovals, "approve")]);
  const approvalGate = await gateById(operator, racedApprovals);
  const approvalAudit = await auditFor(ctx, racedApprovals);
  ctx.check({
    id: "5.4", name: "Two approvals of one email gate at the same moment, email not connected: both refused, gate still pending",
    expected: { statuses: [409, 409], gate: "pending", effectRan: false, "policyGates.approve": 0 },
    seen: { statuses: approvals.map(answer => answer.status), answers: approvals.map(answer => answer.body?.error), gate: approvalGate?.status, effectRan: approvalGate?.effectRan, "policyGates.approve": toolCount(approvalAudit, "policyGates.approve") },
    pass: approvals.every(answer => answer.status === 409) && approvalGate?.status === "pending" && !approvalGate.effectRan && toolCount(approvalAudit, "policyGates.approve") === 0,
  });

  const blocked = ctx.netBlocked().slice(blockedBefore);
  ctx.check({
    id: "5.5", name: "The app's server tried no request to a host other than loopback during 5.1 to 5.4",
    expected: [], seen: blocked.map(entry => `${entry.host}:${entry.port}`), pass: !blocked.length,
  });
}

/** 5b. With the dry-run workflow on: two approvals at once, one dry-run receipt, then the workflow completes. */
export async function checkDryRunApproval(ctx, operator) {
  const { page, api } = operator;
  const blockedBefore = ctx.netBlocked().length;
  const created = await api("POST", "/api/clients", DRY_RUN_CLIENT);
  if (created.status !== 201) throw new Error(`POST /api/clients answered ${created.status}`);
  const clientId = created.body.id;
  await page.goto(`${ctx.url}/dashboard/clients/${clientId}`);
  await hydrated(page);
  const form = page.getByRole("form", { name: "Durable dry-run client pipeline" });
  await form.getByLabel("Lead score (0–100)").fill(String(ctx.thresholds.high));
  await form.getByRole("button", { name: "Run dry-run pipeline" }).click();
  await form.getByText("Paused at human approval.", { exact: false }).waitFor();
  const href = await form.getByRole("link", { name: /^Review gate/ }).getAttribute("href");
  const gateId = new URL(href, ctx.url).searchParams.get("gateId");

  const approvals = await Promise.all([decide(operator, gateId, "approve"), decide(operator, gateId, "approve")]);
  const gate = await gateById(operator, gateId);
  const audit = await auditFor(ctx, gateId);
  const receiptRight = gate?.status === "approved" && gate.dryRun === true && gate.effectRan === true
    && gate.effectReceipt?.mode === "dry-run" && gate.effectReceipt.key === `policy-gate:${gateId}`;
  ctx.check({
    id: "5.6", name: "Dry run: two approvals of one gate at the same moment end with one decision and one dry-run receipt",
    expected: { statuses: [200, 409], status: "approved", dryRun: true, effectRan: true, receipt: { mode: "dry-run", key: `policy-gate:${gateId}` }, "policyGates.approve": 1 },
    seen: { statuses: approvals.map(answer => answer.status), ...gateSummary(gate), "policyGates.approve": toolCount(audit, "policyGates.approve") },
    pass: sameMembers(approvals.map(answer => answer.status), [200, 409]) && receiptRight && toolCount(audit, "policyGates.approve") === 1,
  });

  const again = await decide(operator, gateId, "approve");
  await page.goto(`${ctx.url}/dashboard/clients/${clientId}`);
  await hydrated(page);
  await form.getByRole("button", { name: "Resume after decision" }).click();
  const completed = await form.getByText("Workflow completed.", { exact: false }).waitFor({ timeout: 60000 }).then(() => true, () => false);
  const after = await gateById(operator, gateId);
  const gatesOfClient = await gatesOf(operator, item => JSON.stringify(item).includes(clientId));
  const auditAfter = await auditFor(ctx, gateId);
  ctx.check({
    id: "5.7", name: "Dry run: the receipt is recorded exactly once, a third approval is refused, and the workflow completes", page,
    expected: { thirdApproval: 409, completed: true, gatesForClient: 1, receiptUnchanged: true, "policyGates.approve": 1 },
    seen: {
      thirdApproval: again.status, completed, gatesForClient: gatesOfClient.length,
      receiptUnchanged: JSON.stringify(after?.effectReceipt) === JSON.stringify(gate?.effectReceipt), "policyGates.approve": toolCount(auditAfter, "policyGates.approve"),
    },
    pass: again.status === 409 && completed && gatesOfClient.length === 1 && Boolean(after?.effectReceipt)
      && JSON.stringify(after.effectReceipt) === JSON.stringify(gate?.effectReceipt) && toolCount(auditAfter, "policyGates.approve") === 1,
  });

  const blocked = ctx.netBlocked().slice(blockedBefore);
  ctx.check({
    id: "5.8", name: "The app's server tried no request to a host other than loopback during the dry run",
    expected: [], seen: blocked.map(entry => `${entry.host}:${entry.port}`), pass: !blocked.length,
  });
}

/** 6. Dark by default; light survives a reload and another page; dark again survives too. */
export async function checkTheme(ctx) {
  const { page } = await openSession(ctx, ctx.seed.operator);
  const steps = [];
  const note = async label => steps.push(`${label}: ${await themeName(page)}`);
  const switchTheme = async () => {
    const wasDark = await isDark(page);
    await themeButton(page).click();
    await page.waitForFunction(dark => document.documentElement.classList.contains("dark") === dark, !wasDark, { timeout: 5000 }).catch(() => undefined);
  };
  const revisit = async other => {
    await page.reload();
    await hydrated(page);
    await note("after reload");
    await page.goto(`${ctx.url}${other}`);
    await hydrated(page);
    await note(`on ${other}`);
  };
  await note("first visit");
  await switchTheme();
  await note("after switching");
  await revisit("/dashboard/clients");
  await switchTheme();
  await note("after switching back");
  await revisit("/dashboard/policy-gates");
  const expected = ["first visit: dark", "after switching: light", "after reload: light", "on /dashboard/clients: light",
    "after switching back: dark", "after reload: dark", "on /dashboard/policy-gates: dark"];
  ctx.check({
    id: "6.1", name: "Dark by default; light and dark each survive a reload and a visit to another page", page,
    expected, seen: steps, pass: JSON.stringify(steps) === JSON.stringify(expected),
  });
}

/** 7. The Project Manager chat loads, and a message sent without a model key shows an error instead of hanging. */
export async function checkChat(ctx, operator) {
  const { page } = operator;
  await page.goto(`${ctx.url}/dashboard/agents/project-manager`);
  await hydrated(page);
  const heading = await page.getByRole("heading", { level: 1 }).innerText();
  ctx.check({ id: "7.1", name: "The Project Manager chat page loads", page, expected: "Project Manager", seen: heading, pass: heading === "Project Manager" });

  if (!ctx.guarded()) {
    ctx.check({
      id: "7.2", name: "A message without a model key shows an error",
      expected: "the network guard loaded in the app server before a message is sent",
      seen: "the guard was not seen in the server process; no message was sent", pass: false,
    });
    return;
  }
  const blockedBefore = ctx.netBlocked().length;
  const answer = page.waitForResponse(response => response.url().endsWith("/api/agents/project-manager/chat"), { timeout: 45000 }).catch(() => null);
  const started = Date.now();
  await page.getByPlaceholder(/^Message /).fill("List the Tasks of the website Project.");
  await page.getByRole("button", { name: "Send" }).click();
  const response = await answer;
  // The answer is a stream; its end is when the page has all it will get.
  const body = response
    ? await Promise.race([response.text(), new Promise(resolve => setTimeout(() => resolve(null), 45000))]).catch(() => null)
    : null;
  const finishedMs = body === null ? null : Date.now() - started;
  const error = page.locator("main p.text-red-700");
  const errorText = await error.waitFor({ timeout: body === null ? 1000 : 5000 }).then(() => error.innerText(), () => null);
  const reply = page.locator("main p.uppercase").filter({ hasText: /^Project Manager$/ }).last().locator("xpath=following-sibling::p[1]");
  const replyText = await reply.count() ? await reply.innerText() : null;
  const blocked = ctx.netBlocked().slice(blockedBefore);
  ctx.check({
    id: "7.2", name: "A message sent without a model key shows an error instead of hanging", page,
    expected: { error: "an error message on the page", answerFinished: true, serverOutboundAttempts: [] },
    seen: {
      error: errorText, status: response ? response.status() : "no answer in 45 s", answerFinished: body !== null, finishedMs,
      bodyLength: body?.length ?? null, replyShown: replyText, serverOutboundAttempts: blocked.map(entry => `${entry.host}:${entry.port}`),
    },
    pass: Boolean(errorText) && body !== null && !blocked.length,
  });
}
