import { randomUUID } from "node:crypto";

// The page states the check visits, in order. To add one, add an entry:
//   name     unique; --only matches on it
//   as       "visitor", "operator" (seed agent operator) or "client" (seed client)
//   profile  which app start it needs (config.mjs PROFILES); "standard" when left out
//   setup    creates the data the state needs through the app's HTTP API. It always
//            runs, also when --only leaves the state out, because later states build on it.
//   path     where to go
//   act      what to do on the page after it loads (fill a form, press a button)
//   ready    what must be on screen before the page is checked
//   expects  parts of URLs whose error responses belong to the state
// Put the data a state needs in its setup, not in another state's act: --only skips
// the acts of the states it leaves out, so their effects are missing then.

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

const h1 = name => page => page.getByRole("heading", { level: 1, name });
const text = (content, options) => page => page.getByText(content, options).first();
const formWith = (page, button) => page.locator("form").filter({ has: page.getByRole("button", { name: button }) });

// Submits a form past the browser's own "fill in this field" bubbles, which are
// not part of the page, so that the app's own error message is on screen.
// `watch` is where that message appears when it is not inside the form.
async function submitInvalid(form, fill, watch = form) {
  const before = await watch.innerText();
  await fill?.(form);
  await form.evaluate(element => { element.noValidate = true; element.requestSubmit(); });
  for (let attempt = 0; attempt < 200; attempt++) {
    const now = await watch.innerText();
    // "…" is on the button while the form is still being sent.
    if (now !== before && !now.includes("…")) return;
    await delay(200);
  }
  throw new Error("The form showed no message after an invalid submit");
}

// Without OPENAI_API_KEY the app refuses chat with a 503 before it builds an agent, so
// the failed states send the message to the app. The reply state is answered here in the
// browser instead; that request never reaches the app. No model is called either way.
const CHAT_MODEL_MISSING = "Set OPENAI_API_KEY in the server environment.";
const CHAT_REPLIES = { status: 200, contentType: "text/plain; charset=utf-8", body: "A canned reply from the UI check. No model was called." };
async function sendChat(page, reply) {
  if (reply) await page.route("**/api/agents/*/chat", route => route.fulfill(reply), { times: 1 });
  await page.getByRole("textbox", { name: /^Message / }).fill("List the Tasks of the website Project.");
  await page.getByRole("button", { name: "Send" }).click();
}
// Playwright cannot break a response part-way, so the page's own fetch answers the next
// chat request with a reply that breaks after its first piece, as a dropped stream does.
async function sendChatCutOff(page) {
  await page.evaluate(() => {
    const pageFetch = window.fetch;
    window.fetch = async (input, init) => {
      if (!String(input).endsWith("/chat")) return pageFetch(input, init);
      window.fetch = pageFetch;
      let sent = false;
      const body = new ReadableStream({
        pull: controller => {
          if (sent) return controller.error(new TypeError("network error"));
          sent = true;
          controller.enqueue(new TextEncoder().encode("The first part of a reply from the UI check."));
        },
      });
      return new Response(body, { status: 200, headers: { "Content-Type": "text/plain; charset=utf-8" } });
    };
  });
  await sendChat(page);
}
const CHAT_CUT_OFF = "The reply stopped part-way because the AI model call failed.";
const CHAT_EMPTY_REPLY = { status: 200, contentType: "text/plain; charset=utf-8", body: "" };

const createClient = (world, name, contactEmail) => world.post("/api/clients", { name, ...(contactEmail ? { contactEmail } : {}) });
const createProject = (world, clientId, name) =>
  world.post(`/api/clients/${clientId}/projects`, { name, budget: "12000", timelineStart: "2027-01-11", timelineEnd: "2027-03-26" });
const createLead = (world, name) => world.post("/api/operator-pilot", { id: randomUUID(), name, email: "lead@fictional.test" });
const emailGate = (world, subject) => world.post("/api/policy-gates", {
  actionType: "client_email",
  payload: { to: "lead@northwind.test", subject, body: "Hello,\n\nHere is this week's update on the website rebuild.\n\nThe agency team" },
});
const createReview = (world, projectId, title) =>
  world.post(`/api/projects/${projectId}/design-reviews`, { title, assetUrl: "https://assets.example.test/design.png" });
const gate = (page, found) => page.locator(`#gate-${found.id}`);
const review = (page, title) => page.getByRole("listitem").filter({ hasText: title });

async function saveLeadDraft(page) {
  const assessment = formWith(page, "Save assessment");
  await assessment.getByLabel("Score (0–100)").fill("72");
  await assessment.getByLabel("Reason or next question").fill("Asked for a quote on a five-page site.");
  await assessment.getByRole("button", { name: "Save assessment" }).click();
  await page.getByText("Assessment saved.").waitFor();
  const draft = formWith(page, "Save draft revision");
  await draft.getByLabel("Subject").fill("Your website quote");
  await draft.getByLabel("Message").fill("Hello,\n\nThank you for your inquiry. Could we talk on Thursday?");
  await draft.getByRole("button", { name: "Save draft revision" }).click();
  await page.getByText("Draft revision saved for review.").waitFor();
}

async function runDryRunPipeline(page) {
  await page.getByRole("button", { name: "Run dry-run pipeline" }).click();
  await page.getByText("Paused at human approval.", { exact: false }).waitFor();
}

async function approveDryRunGate(page) {
  await runDryRunPipeline(page);
  const link = page.getByRole("link", { name: /^Review gate/ });
  const found = { id: new URL(await link.getAttribute("href"), page.url()).searchParams.get("gateId") };
  await link.click();
  await gate(page, found).getByRole("button", { name: /^Approve / }).click();
  await gate(page, found).filter({ hasText: "approved" }).waitFor();
}

export const STATES = [
  { name: "home", as: "visitor", path: "/", ready: h1("Operate the agency") },
  { name: "signin", as: "visitor", path: "/signin", ready: h1("Sign in") },
  {
    name: "signin-wrong-password", as: "visitor", path: "/signin",
    act: async (page, world) => {
      await page.locator('input[name="email"]').fill(world.seed.operator.email);
      await page.locator('input[name="password"]').fill("not-the-password");
      await page.locator('form:has(input[name="password"]) button[type="submit"]').click();
    },
    ready: page => page.getByRole("alert").filter({ hasText: "Sign-in was not completed" }),
  },
  { name: "pay-thank-you", as: "visitor", path: "/pay/thank-you", ready: h1("Thank you") },
  { name: "pay-cancelled", as: "visitor", path: "/pay/cancelled", ready: h1("Payment not completed") },
  { name: "not-found", as: "visitor", path: "/this-page-does-not-exist", ready: text("This page could not be found."), expects: ["/this-page-does-not-exist"] },

  { name: "dashboard", as: "operator", path: "/dashboard", ready: h1("Dashboard") },
  { name: "audit-log-empty", as: "operator", path: "/dashboard/audit-log", ready: text("No audit entries yet.") },
  { name: "clients-empty", as: "operator", path: "/dashboard/clients", ready: text("No clients yet.") },
  {
    name: "clients-form-error", as: "operator", path: "/dashboard/clients",
    act: page => submitInvalid(formWith(page, "Create client")),
    ready: h1("Clients"),
  },
  { name: "gates-empty", as: "operator", path: "/dashboard/policy-gates", ready: text("No pending gates.") },
  {
    name: "gates-form-error", as: "operator", path: "/dashboard/policy-gates",
    act: page => submitInvalid(formWith(page, "Queue email for approval")),
    ready: h1("Policy gate queue"),
  },
  { name: "connections", as: "operator", path: "/dashboard/connections", ready: h1("Connections") },
  { name: "agents", as: "operator", path: "/dashboard/agents", ready: h1("Your team") },
  { name: "agent", as: "operator", path: "/dashboard/agents/tech-lead", ready: h1("Tech Lead") },
  {
    name: "agent-chat-failed", as: "operator", path: "/dashboard/agents/tech-lead",
    act: page => sendChat(page),
    ready: text(CHAT_MODEL_MISSING), expects: ["/api/agents/"],
  },
  {
    name: "agent-chat-cut-off", as: "operator", path: "/dashboard/agents/tech-lead",
    act: sendChatCutOff,
    ready: page => page.getByRole("alert").filter({ hasText: CHAT_CUT_OFF }),
  },
  {
    name: "agent-chat-empty-reply", as: "operator", path: "/dashboard/agents/tech-lead",
    act: page => sendChat(page, CHAT_EMPTY_REPLY),
    ready: text("(No reply)"),
  },
  { name: "project-manager", as: "operator", path: "/dashboard/agents/project-manager", ready: h1("Project Manager") },
  {
    name: "project-manager-chat-failed", as: "operator", path: "/dashboard/agents/project-manager",
    act: page => sendChat(page),
    ready: text(CHAT_MODEL_MISSING), expects: ["/api/agents/"],
  },
  {
    name: "project-manager-chat-canned-reply", as: "operator", path: "/dashboard/agents/project-manager",
    act: page => sendChat(page, CHAT_REPLIES),
    ready: text("A canned reply from the UI check."),
  },
  {
    name: "project-manager-chat-cut-off", as: "operator", path: "/dashboard/agents/project-manager",
    act: sendChatCutOff,
    ready: page => page.getByRole("alert").filter({ hasText: CHAT_CUT_OFF }),
  },
  {
    name: "project-manager-chat-empty-reply", as: "operator", path: "/dashboard/agents/project-manager",
    act: page => sendChat(page, CHAT_EMPTY_REPLY),
    ready: text("(No reply)"),
  },
  { name: "pilot-empty", as: "operator", path: "/dashboard/operator-pilot", ready: text("No saved leads.") },
  {
    name: "pilot-form-error", as: "operator", path: "/dashboard/operator-pilot",
    act: page => submitInvalid(formWith(page, "Save lead")),
    ready: h1("Operator pilot"), expects: ["/api/operator-pilot"],
  },

  {
    name: "clients-list", as: "operator", path: "/dashboard/clients",
    setup: async world => {
      world.data.client = await createClient(world, "Northwind Example", "lead@northwind.test");
      world.data.bareClient = await createClient(world, "Bare Example");
      world.data.pipelineClient = await createClient(world, "Pipeline Example", "lead@pipeline.test");
    },
    ready: page => page.getByRole("link", { name: "Northwind Example" }),
  },
  { name: "client-new", as: "operator", path: world => `/dashboard/clients/${world.data.bareClient.id}`, ready: h1("Bare Example") },
  {
    name: "client", as: "operator", path: world => `/dashboard/clients/${world.data.client.id}`,
    setup: async world => {
      world.data.project = await createProject(world, world.data.client.id, "Website rebuild");
      world.data.emptyProject = await createProject(world, world.data.client.id, "Brand refresh");
    },
    ready: page => page.getByRole("link", { name: "Website rebuild" }),
  },
  {
    name: "client-pipeline-run", as: "operator", path: world => `/dashboard/clients/${world.data.pipelineClient.id}`,
    act: async page => {
      const form = formWith(page, "Run client pipeline");
      await form.getByLabel("Lead score (0–100)").fill("82");
      await form.getByRole("button", { name: "Run client pipeline" }).click();
    },
    ready: text("onboard · score 82"),
  },
  {
    name: "client-form-errors", as: "operator", path: world => `/dashboard/clients/${world.data.bareClient.id}`,
    act: async page => {
      await submitInvalid(formWith(page, "Run client pipeline"), form => form.getByLabel("Lead score (0–100)").fill("150"));
      await submitInvalid(formWith(page, "Create project"));
    },
    ready: h1("Bare Example"), expects: ["/pipeline"],
  },
  { name: "project-empty", as: "operator", path: world => `/dashboard/projects/${world.data.emptyProject.id}`, ready: h1("Brand refresh") },
  {
    name: "project", as: "operator", path: world => `/dashboard/projects/${world.data.project.id}`,
    setup: async world => {
      const { id } = world.data.project;
      const tasks = [];
      for (const [title, description, assignee] of [
        ["Write the page copy", "Home, services and contact pages.", "writer@agency.test"],
        ["Build the home page", "From the approved design.", "frontend@agency.test"],
        ["Set up hosting", "", null],
        ["Collect brand assets", "Logo files and colours from the Client.", null],
      ]) tasks.push(await world.post(`/api/projects/${id}/tasks`, { title, description, assignee }));
      await world.patch(`/api/tasks/${tasks[1].id}`, { status: "in_progress" });
      await world.patch(`/api/tasks/${tasks[2].id}`, { status: "done" });
      await world.post(`/api/projects/${id}/artifacts`, {
          kind: "brief",
          title: "Project brief",
          body: "Rebuild the marketing site.\nLaunch before the spring campaign.",
          structuredBrief: {
            objectives: ["Rebuild the marketing site"],
            deliverables: ["Responsive website", "Booking inquiry form"],
            constraints: ["Launch before the spring campaign"],
            assumptions: ["The Client supplies final copy"],
            risks: ["Brand assets are not yet available"],
            unansweredQuestions: ["Who approves the final design?"],
          },
        });
      world.data.sow = await world.post(`/api/projects/${id}/artifacts`, { kind: "sow", title: "Statement of work", body: "Five pages, one round of revisions, launch support." });
      await createReview(world, id, "Home page design");
      await world.post(`/api/projects/${id}/github`, { githubRepo: "example-org/website" });
      // Past 80% of the budget, so a budget alert shows.
      await world.post(`/api/projects/${id}/spend`, { amount: 10000 });
    },
    ready: text("Build the home page"),
  },
  {
    name: "project-structured-intake-upload", as: "operator", path: world => "/dashboard/projects/" + world.data.project.id,
    act: async page => {
      const form = formWith(page, "Generate structured brief");
      await form.locator('input[type="file"]').setInputFiles({
        name: "client-brief.md",
        mimeType: "text/markdown",
        buffer: Buffer.from("# Client request\n\nRebuild the site with a booking inquiry form."),
      });
      await page.waitForFunction(() =>
        document.querySelector('textarea[name="source"]')?.value.includes("Rebuild the site with a booking inquiry form."));
    },
    ready: page => page.locator('textarea[name="source"]'),
  },
  {
    name: "project-structured-brief", as: "operator", path: world => "/dashboard/projects/" + world.data.project.id,
    act: async page => {
      const form = formWith(page, "Save structured brief");
      await form.locator('input[name="title"]').fill("Reviewed project brief");
      await form.locator('textarea[name="objectives"]').fill("Rebuild the marketing site\nIncrease qualified inquiries");
      await form.locator('textarea[name="unansweredQuestions"]').fill("Who approves the final design?\nWhat is the exact launch date?");
      await form.getByRole("button", { name: "Save structured brief" }).click();
    },
    ready: text("Brief saved."),
  },
  {
    name: "project-form-errors", as: "operator", path: world => "/dashboard/projects/" + world.data.project.id,
    act: async page => {
      await submitInvalid(formWith(page, "Generate structured brief"));
      await submitInvalid(formWith(page, "Add spend"));
      await submitInvalid(formWith(page, "Create artifact"));
      await submitInvalid(formWith(page, "Create design review"));
      await submitInvalid(formWith(page, "Bind GitHub repo"), form => form.locator('input[name="githubRepo"]').fill("not a repository"));
      await submitInvalid(formWith(page, "Add task"));
    },
    ready: h1("Website rebuild"), expects: ["/design-reviews"],
  },
  {
    // Figma is not connected, so the app refuses the link without calling Figma.
    name: "project-figma-refused", as: "operator", path: world => `/dashboard/projects/${world.data.project.id}`,
    act: async page => {
      const form = formWith(page, "Create design review");
      await form.getByLabel("Title").fill("Pricing page design");
      await form.getByPlaceholder(/^https:\/\/www\.figma\.com/).fill("https://www.figma.com/design/AbCdEfGh123/Pricing");
      await form.getByRole("button", { name: "Create design review" }).click();
    },
    ready: text("Failed to attach Figma file", { exact: false }), expects: ["/design-reviews"],
  },
  {
    // The check fails the request in the browser, as a dropped connection does; the app never sees it.
    name: "project-design-review-unreachable", as: "operator", path: world => `/dashboard/projects/${world.data.project.id}`,
    act: async page => {
      await page.route("**/api/projects/*/design-reviews", route => route.abort(), { times: 1 });
      const form = formWith(page, "Create design review");
      await form.getByLabel("Title").fill("Pricing page design");
      await form.getByRole("button", { name: "Create design review" }).click();
    },
    ready: page => page.getByRole("alert").filter({ hasText: "AgencyOS could not be reached" }), expects: ["/design-reviews"],
  },
  {
    name: "project-sow-queued", as: "operator", path: world => `/dashboard/projects/${world.data.project.id}`,
    act: page => page.getByRole("button", { name: "Send to Client (policy gate)" }).click(),
    ready: page => page.locator('[role="status"] p').first(),
  },
  {
    // The Client has no contact email, so the SOW cannot be queued.
    name: "project-sow-refused", as: "operator", path: world => `/dashboard/projects/${world.data.bareProject.id}`,
    setup: async world => {
      world.data.bareProject = await createProject(world, world.data.bareClient.id, "Bare project");
      await world.post(`/api/projects/${world.data.bareProject.id}/artifacts`, { kind: "sow", title: "Statement of work", body: "Three pages." });
    },
    act: page => page.getByRole("button", { name: "Send to Client (policy gate)" }).click(),
    ready: page => page.locator('[role="status"] p').first(),
  },
  {
    name: "gates-pending", as: "operator", path: "/dashboard/policy-gates",
    setup: async world => {
      const { project, sow } = world.data;
      await emailGate(world, "Weekly update");
      await world.post("/api/policy-gates", { actionType: "invoice_or_deposit", projectId: project.id, payload: { amount: 2500 } });
      await world.post(`/api/projects/${project.id}/artifacts/send-sow`, { artifactId: sow.id });
    },
    ready: page => page.getByRole("heading", { name: /^Pending \([1-9]/ }),
  },
  {
    name: "gates-denied", as: "operator", path: "/dashboard/policy-gates",
    setup: async world => { world.data.deniedGate = await emailGate(world, "An email to deny"); },
    act: (page, world) => gate(page, world.data.deniedGate).getByRole("button", { name: /^Deny / }).click(),
    ready: (page, world) => gate(page, world.data.deniedGate).filter({ hasText: "denied" }),
  },
  {
    name: "gates-approval-refused", as: "operator", path: "/dashboard/policy-gates",
    setup: async world => { world.data.refusedGate = await emailGate(world, "An email that cannot be sent yet"); },
    act: (page, world) => gate(page, world.data.refusedGate).getByRole("button", { name: /^Approve / }).click(),
    ready: (page, world) => gate(page, world.data.refusedGate).getByRole("alert"),
  },
  {
    // Writes made through the app above, and more than one page of them.
    name: "audit-log", as: "operator", path: "/dashboard/audit-log",
    setup: async world => {
      const client = await createClient(world, "Audit Example");
      const project = await createProject(world, client.id, "Audit trail project");
      for (let index = 1; index <= 50; index++) await world.post(`/api/projects/${project.id}/tasks`, { title: `Audit task ${index}` });
    },
    ready: page => page.getByRole("link", { name: "Older entries" }),
  },
  {
    name: "audit-log-older", as: "operator", path: "/dashboard/audit-log",
    act: page => page.getByRole("link", { name: "Older entries" }).click(),
    ready: page => page.getByRole("link", { name: "Newest entries" }),
  },
  {
    name: "audit-log-details-open", as: "operator", path: "/dashboard/audit-log",
    act: page => page.locator("summary").first().click(),
    ready: page => page.locator("details[open] pre").first(),
  },
  {
    name: "audit-log-filtered", as: "operator", path: "/dashboard/audit-log",
    act: async page => {
      const correlationId = await page.locator("dd a[href*='correlationId=']").first().innerText();
      await page.getByLabel("Correlation id").fill(correlationId);
      await page.getByRole("button", { name: "Show entries" }).click();
    },
    ready: page => page.getByRole("heading", { level: 2, name: /^Entries for correlation id / }),
  },
  { name: "audit-log-no-match", as: "operator", path: "/dashboard/audit-log?correlationId=no-such-request", ready: text("No entries match this correlation id.") },
  {
    name: "pilot-list", as: "operator", path: "/dashboard/operator-pilot",
    setup: async world => {
      world.data.lead = await createLead(world, "Fictional Lead");
      world.data.draftLead = await createLead(world, "Fictional Lead With Draft");
      world.data.approvedLead = await createLead(world, "Fictional Lead Approved");
    },
    ready: page => page.getByRole("link", { name: "Fictional Lead", exact: true }),
  },
  { name: "pilot-lead", as: "operator", path: world => `/dashboard/operator-pilot/${world.data.lead.id}`, ready: h1("Fictional Lead") },
  {
    name: "pilot-lead-form-error", as: "operator", path: world => `/dashboard/operator-pilot/${world.data.lead.id}`,
    act: page => submitInvalid(formWith(page, "Save assessment"), form => form.getByLabel("Score (0–100)").fill("500"), page.locator("main")),
    ready: page => page.getByRole("link", { name: "Reload lead" }), expects: ["/api/operator-pilot/"],
  },
  {
    name: "pilot-lead-draft", as: "operator", path: world => `/dashboard/operator-pilot/${world.data.draftLead.id}`,
    act: saveLeadDraft,
    ready: page => page.getByRole("button", { name: "Approve saved draft for manual follow-up" }),
  },
  {
    name: "pilot-lead-declined", as: "operator", path: world => `/dashboard/operator-pilot/${world.data.declinedLead.id}`,
    setup: async world => { world.data.declinedLead = await createLead(world, "Fictional Lead Declined"); },
    act: async page => {
      await saveLeadDraft(page);
      await page.getByRole("button", { name: "Decline saved draft" }).click();
    },
    ready: text("Draft declined."),
  },
  {
    name: "pilot-lead-approved", as: "operator", path: world => `/dashboard/operator-pilot/${world.data.approvedLead.id}`,
    act: async page => {
      await saveLeadDraft(page);
      await page.getByRole("button", { name: "Approve saved draft for manual follow-up" }).click();
    },
    ready: text("Draft approved. Nothing was sent."),
  },

  { name: "portal-empty", as: "client", path: "/portal", ready: text("No projects yet.") },
  {
    name: "portal", as: "client", path: "/portal",
    setup: async world => {
      // The app creates the seed Client when the client first opens the portal.
      await world.session("client");
      const project = world.data.portalProject = await createProject(world, world.seed.clientId, "Portal example project");
      await createReview(world, project.id, "Landing page design");
      await createReview(world, project.id, "Checkout flow design");
      world.data.staleReview = await createReview(world, project.id, "Logo design");
    },
    ready: page => page.getByRole("link", { name: "Portal example project" }),
  },
  { name: "portal-project", as: "client", path: world => `/portal/projects/${world.data.portalProject.id}`, ready: h1("Portal example project") },
  {
    name: "portal-review-rejected", as: "client", path: world => `/portal/projects/${world.data.portalProject.id}`,
    act: async page => {
      const item = review(page, "Checkout flow design");
      await item.getByPlaceholder("Annotation (optional)").fill("The pay button is hard to find.");
      await item.getByRole("button", { name: "Reject" }).click();
    },
    ready: text("Annotation: The pay button is hard to find."),
  },
  {
    name: "portal-review-error", as: "client", path: world => `/portal/projects/${world.data.portalProject.id}`,
    act: async (page, world) => {
      // Decided behind the open page, so its Approve button is now out of date.
      const client = await world.session("client");
      await client.post(`/api/projects/${world.data.portalProject.id}/design-reviews/${world.data.staleReview.id}/decision`, { decision: "approve" });
      await review(page, "Logo design").getByRole("button", { name: "Approve" }).click();
    },
    ready: text(/^Review already/), expects: ["/decision"],
  },

  { name: "signin-github", profile: "dry-run", as: "visitor", path: "/signin", ready: page => page.getByRole("button", { name: "Continue with GitHub" }) },
  {
    // Auth.js is not reached, so the browser never leaves for GitHub.
    name: "signin-github-failed", profile: "dry-run", as: "visitor", path: "/signin",
    act: async page => {
      await page.route("**/api/auth/signin/github**", route => route.abort(), { times: 1 });
      await page.getByRole("button", { name: "Continue with GitHub" }).click();
    },
    ready: page => page.getByRole("alert").filter({ hasText: "Unable to start GitHub sign-in" }), expects: ["/api/auth/signin/github"],
  },
  {
    name: "client-dry-run", profile: "dry-run", as: "operator", path: world => `/dashboard/clients/${world.data.dryRunClient.id}`,
    setup: async world => { world.data.dryRunClient = await createClient(world, "Dry Run Example", "lead@dry-run.test"); },
    ready: page => page.getByRole("button", { name: "Run dry-run pipeline" }),
  },
  {
    name: "client-dry-run-no-contact", profile: "dry-run", as: "operator", path: world => `/dashboard/clients/${world.data.noContactClient.id}`,
    setup: async world => { world.data.noContactClient = await createClient(world, "No Contact Example"); },
    ready: text("A saved contact ending in .test is required", { exact: false }),
  },
  {
    name: "client-dry-run-paused", profile: "dry-run", as: "operator", path: world => `/dashboard/clients/${world.data.pausedClient.id}`,
    setup: async world => { world.data.pausedClient = await createClient(world, "Paused Example", "lead@paused.test"); },
    act: runDryRunPipeline,
    ready: page => page.getByRole("link", { name: /^Review gate/ }),
  },
  {
    name: "gates-dry-run-approved", profile: "dry-run", as: "operator", path: world => `/dashboard/clients/${world.data.approvedClient.id}`,
    setup: async world => { world.data.approvedClient = await createClient(world, "Approved Example", "lead@approved.test"); },
    act: approveDryRunGate,
    ready: h1("Policy gate queue"),
  },
  {
    name: "client-dry-run-completed", profile: "dry-run", as: "operator", path: world => `/dashboard/clients/${world.data.completedClient.id}`,
    setup: async world => { world.data.completedClient = await createClient(world, "Completed Example", "lead@completed.test"); },
    act: async (page, world) => {
      await approveDryRunGate(page);
      await page.goto(`${world.url}/dashboard/clients/${world.data.completedClient.id}`);
      await page.getByRole("button", { name: "Resume after decision" }).click();
    },
    ready: text("Workflow completed.", { exact: false }),
  },
];

/** What a local run cannot reach, and why. It goes into the report as it is. */
export const NOT_COVERED = [
  "A paid, processing, failed or expired Deposit request on the Project page and the client portal: a Deposit request is only stored when a Deposit gate is approved with Stripe connected.",
  "A SOW under Delivery artifacts in the client portal: the portal shows a SOW only once its send was approved and Resend accepted the email, so it needs Resend connected.",
  "A connected service on the connections page and its Test connection button: a service counts as connected only with its keys set, and then the app would call the provider.",
  "An approval that succeeds or fails at the provider (the Resend or Stripe outcome on the approval queue): needs real credentials.",
  "A real agent reply, a reply while it streams and AI draft suggestions in the operator pilot: they call a model. The canned, empty and cut-off reply states are made by the check in the browser.",
  "The Linear sync log with entries on the dashboard: needs Linear connected.",
  "A design review with a Figma deep-link: needs Figma connected. The refusal while Figma is not connected is covered.",
  "The GitHub sign-in round trip and the sign-in page as production shows it (GitHub button only, no local sign-in form).",
  "DryRunWorkflowForm (src/app/dashboard/clients/[clientId]/dry-run-workflow-form.tsx): no page renders it.",
  "The browser's own validation bubbles on required fields: they are not part of the page.",
  "The \"storage is unavailable\" messages of the operator pilot and the app's error pages (src/app/error.tsx, src/app/global-error.tsx): they need a broken database or a crashing page. docs/accessibility-check.md says how the error pages were checked by hand.",
];
