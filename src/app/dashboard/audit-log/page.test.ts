import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { auth } from "@/auth";
import {
  createInMemoryAgentActionLogRepository,
  type AgentActionLogRepository,
} from "@/lib/agent-action-logs/agent-action-log-repository";
import type { AgentActionLogCreateInput } from "@/lib/agent-action-logs/schemas";
import type { AuthSession } from "@/lib/auth/session-context";

const mocks = vi.hoisted(() => ({
  logs: undefined as AgentActionLogRepository | undefined,
  opened: 0,
}));

vi.mock("@/auth", () => ({ auth: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`redirect:${to}`);
  }),
}));
vi.mock("@/lib/agent-action-logs/get-agent-action-log-repository", () => ({
  getAgentActionLogRepository: async () => {
    mocks.opened += 1;
    return mocks.logs!;
  },
}));

import AuditLogPage from "./page";

const TENANT = "tenant-default";
const operator: AuthSession = { user: { id: "user-operator", role: "agent-operator", tenantId: TENANT } };

const signIn = (session: AuthSession) => {
  vi.mocked(auth as unknown as () => Promise<AuthSession>).mockResolvedValue(session);
};

const render = async (query: Record<string, string | string[]> = {}) =>
  renderToStaticMarkup(await AuditLogPage({ searchParams: Promise.resolve(query) }));

const append = (entry: Partial<AgentActionLogCreateInput> = {}) =>
  mocks.logs!.append({
    tenantId: TENANT,
    agentName: "agent-operator",
    toolName: "tasks.create",
    input: { title: "Draft homepage" },
    output: { id: "task-1" },
    status: "success",
    correlationId: "corr-1",
    ...entry,
  });

// The list item of one entry, from its heading to the end of the item.
const itemOf = (html: string, heading: string) => {
  const start = html.indexOf(`>${heading}</h3>`);
  expect(start).toBeGreaterThan(-1);
  return html.slice(start, html.indexOf("</li>", html.indexOf("</details>", start)));
};

const hrefOf = (html: string, text: string) => {
  const match = html.match(new RegExp(`<a[^>]*href="([^"]*)"[^>]*>${text}</a>`));
  expect(match).not.toBeNull();
  return match![1]!.replaceAll("&amp;", "&");
};

const queryOf = (href: string) => Object.fromEntries(new URL(href, "http://localhost").searchParams);

describe("audit log page", () => {
  beforeEach(() => {
    mocks.logs = createInMemoryAgentActionLogRepository();
    mocks.opened = 0;
  });

  it.each([
    ["an anonymous visitor", null],
    ["a Client", { user: { id: "user-client", role: "client", tenantId: TENANT } }],
    ["an unknown role", { user: { id: "user-x", role: "viewer", tenantId: TENANT } }],
  ] as const)("sends %s to sign in without opening the log", async (_who, session) => {
    signIn(session);

    await expect(render()).rejects.toThrow("redirect:/signin");
    expect(mocks.opened).toBe(0);
  });

  it("shows each entry as text: when, who, what, the result, its records and its correlation id", async () => {
    signIn(operator);
    const created = await append({ toolName: "projects.create", agentName: "admin", correlationId: "corr-project",
      projectId: "project-1", clientId: "client-1", input: { name: "Website rebuild", budget: 12000 },
      output: { id: "project-1", name: "Website rebuild" } });
    await append({ toolName: "policyGates.approve", status: "error", correlationId: "corr-gate", taskId: "task-9",
      projectId: "project-1", output: { error: "RESEND_API_KEY is not set" } });

    const html = await render();

    expect(html.match(/<h1\b/g)).toHaveLength(1);
    const project = itemOf(html, "Project created: Website rebuild");
    expect(project).toMatch(/<dt[^>]*>Action<\/dt><dd[^>]*><code>projects.create<\/code><\/dd>/);
    expect(project).toContain(`<time dateTime="${created.timestamp}">`);
    expect(project).toContain(`${created.timestamp.replace("T", " ").replace("Z", "")} UTC</time>`);
    expect(project).toMatch(/<dt[^>]*>Who<\/dt><dd[^>]*>admin<\/dd>/);
    expect(project).toMatch(/<dt[^>]*>Result<\/dt><dd[^>]*>Succeeded<\/dd>/);
    expect(project).toContain('href="/dashboard/clients/client-1"');
    expect(project).toContain('href="/dashboard/projects/project-1"');
    expect(project).toContain('href="/dashboard/audit-log?correlationId=corr-project"');
    expect(project).toMatch(/<summary[^>]*>Input and result<span class="sr-only"> of Project created: Website rebuild at [^<]+ UTC<\/span><\/summary>/);
    expect(project).toContain(`>${JSON.stringify({ name: "Website rebuild", budget: 12000 }, null, 2).replaceAll('"', "&quot;")}</pre>`);

    const gate = itemOf(html, "policyGates.approve");
    expect(gate).toMatch(/<dt[^>]*>Result<\/dt><dd[^>]*>Failed<\/dd>/);
    expect(gate).toContain("Task task-9");
    expect(gate).not.toContain("/tasks/");
    expect(gate).toContain("RESEND_API_KEY is not set");
    // Newest first.
    expect(html.indexOf(">policyGates.approve</h3>")).toBeLessThan(html.indexOf(">Project created: Website rebuild</h3>"));
  });

  it("names a Client creation in plain words and links an older entry's Client from its output", async () => {
    signIn(operator);
    // As the API handler wrote it before entries stored a clientId.
    await append({ toolName: "clients.create", correlationId: "corr-client", input: { name: "Acme Co" },
      output: { id: "client-1", name: "Acme Co" } });
    await append({ toolName: "projects.recordSpend", correlationId: "corr-spend", projectId: "project-1",
      clientId: "client-1", input: { projectId: "project-1", amount: 250 }, output: { id: "project-1", name: "Website" } });

    const html = await render();

    const client = itemOf(html, "Client created: Acme Co");
    expect(client).toContain("<code>clients.create</code>");
    expect(hrefOf(client, "Client client-1")).toBe("/dashboard/clients/client-1");
    const spend = itemOf(html, "Spend recorded: Website");
    expect(spend).toContain("<code>projects.recordSpend</code>");
    expect(hrefOf(spend, "Client client-1")).toBe("/dashboard/clients/client-1");
    expect(hrefOf(spend, "Project project-1")).toBe("/dashboard/projects/project-1");
  });

  it("names the Stripe webhook's Deposit entries by what happened, with the amount credited", async () => {
    signIn(operator);
    const deposit = (toolName: string, output: Record<string, unknown>, status: "success" | "error" = "success") =>
      append({ agentName: "stripe-webhook", toolName, output, status, projectId: "project-1" });
    await deposit("deposits.markProcessing", { outcome: "payment_processing" });
    await deposit("deposits.credit", { outcome: "credited", amount: 1250.5, depositTotal: 1550.5 });
    await deposit("deposits.credit", { outcome: "already_credited", amount: 1250.5, depositTotal: 1550.5 });
    await deposit("deposits.markFailed", { outcome: "payment_failed" });
    await deposit("deposits.markFailed", { outcome: "mismatch" }, "error");

    const html = await render();

    expect(itemOf(html, "Deposit credited: $1,250.50")).toContain("<code>deposits.credit</code>");
    expect(itemOf(html, "Deposit already credited: $1,250.50")).toContain("<code>deposits.credit</code>");
    expect(itemOf(html, "Deposit payment processing")).toContain("<code>deposits.markProcessing</code>");
    expect(itemOf(html, "Deposit payment failed")).toContain("<code>deposits.markFailed</code>");
    const refused = itemOf(html, "Deposit refused: Checkout Session does not match its request");
    expect(refused).toContain("<code>deposits.markFailed</code>");
    expect(refused).toMatch(/<dt[^>]*>Result<\/dt><dd[^>]*>Failed<\/dd>/);
  });

  it("leaves out the records line when an entry names none", async () => {
    signIn(operator);
    await append({ toolName: "rag.query" });

    expect(itemOf(await render(), "rag.query")).not.toContain("Concerns");
  });

  it("shows a stored value that contains markup as text", async () => {
    signIn(operator);
    await append({ toolName: "<img src=x onerror=alert(1)>", agentName: "<b>Mallory</b>",
      correlationId: "\"><script>alert(1)</script>", clientId: "\"><script>alert(2)</script>",
      input: { name: "<script>alert(3)</script>" } });

    const html = await render();

    expect(html).not.toMatch(/<script|<img|<b>Mallory/);
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).toContain("&lt;b&gt;Mallory&lt;/b&gt;");
    expect(html).toContain("&lt;script&gt;alert(3)&lt;/script&gt;");
    expect(html).toContain(`href="/dashboard/clients/${encodeURIComponent("\"><script>alert(2)</script>")}"`);
  });

  it("keeps a javascript: URL in a stored value inside the dashboard's own paths", async () => {
    signIn(operator);
    await append({ toolName: "clients.create", correlationId: "javascript:alert(1)",
      output: { id: "javascript:alert(2)", name: "javascript:alert(3)" } });
    await append({ toolName: "projects.create", projectId: "javascript:alert(4)" });

    const html = await render();
    const hrefs = [...html.matchAll(/href="([^"]*)"/g)].map((match) => match[1]!);

    expect(hrefs.filter((href) => !href.startsWith("/dashboard"))).toEqual([]);
    expect(hrefs).toContain(`/dashboard/clients/${encodeURIComponent("javascript:alert(2)")}`);
    expect(hrefs).toContain(`/dashboard/projects/${encodeURIComponent("javascript:alert(4)")}`);
    expect(html).toContain(">Client created: javascript:alert(3)</h3>");
  });

  it.each([
    ["regex characters", ".*"],
    ["markup", "\"><script>alert(1)</script>"],
    ["20 kB", "c".repeat(20_000)],
  ])("shows no match, and no markup, for a correlation id filter of %s", async (_what, correlationId) => {
    signIn(operator);
    await append({ toolName: "clients.create" });

    const html = await render({ correlationId });

    expect(html).toContain("No entries match this correlation id.");
    expect(html).not.toContain(">Client created</h3>");
    expect(html).not.toMatch(/<script/);
  });

  it("shows only the session tenant's entries", async () => {
    signIn(operator);
    await append({ toolName: "clients.create" });
    await append({ toolName: "clients.delete", tenantId: "tenant-other" });

    const html = await render();

    expect(html).toContain(">Client created</h3>");
    expect(html).not.toContain("clients.delete");
  });

  it("says when there are no entries at all", async () => {
    signIn(operator);

    const html = await render();

    expect(html).toContain("No audit entries yet.");
    expect(html).not.toContain("<ol");
    expect(html).not.toContain("Older entries</a>");
  });

  it("filters by correlation id and says when none match", async () => {
    signIn(operator);
    await append({ toolName: "tasks.create", correlationId: "corr-1" });
    await append({ toolName: "tasks.update", correlationId: "corr-2" });

    const matched = await render({ correlationId: "corr-2" });
    const none = await render({ correlationId: "corr-none" });

    expect(matched).toContain(">Task updated</h3>");
    expect(matched).not.toContain(">Task created</h3>");
    expect(matched).toContain("Entries for correlation id corr-2");
    expect(matched).toMatch(/<input[^>]*name="correlationId"[^>]*value="corr-2"/);
    expect(hrefOf(matched, "Show all entries")).toBe("/dashboard/audit-log");
    expect(none).toContain("No entries match this correlation id.");
    expect(none).not.toContain("No audit entries yet.");
  });

  it("labels the filter field and sends it with a plain GET form", async () => {
    signIn(operator);

    const html = await render();

    expect(html).toMatch(/<form[^>]* action="\/dashboard\/audit-log" method="get">/);
    expect(html).toMatch(/<label[^>]*>Correlation id<input[^>]*name="correlationId"/);
  });

  it("pages through older entries with a link, and keeps the filter", async () => {
    signIn(operator);
    for (let index = 1; index <= 52; index++) await append({ toolName: `tool.${index}` });
    await append({ toolName: "tool.other", correlationId: "corr-other" });

    const first = await render({ correlationId: "corr-1" });
    expect(first.match(/<h3\b/g)).toHaveLength(50);
    expect(first).not.toContain("Newest entries</a>");
    const older = queryOf(hrefOf(first, "Older entries"));
    expect(older.correlationId).toBe("corr-1");

    await append({ toolName: "tool.added-meanwhile" });
    const second = await render(older);

    expect(second.match(/<h3\b/g)).toHaveLength(2);
    expect(second).toContain(">tool.2</h3>");
    expect(second).toContain(">tool.1</h3>");
    expect(second).not.toContain("Older entries</a>");
    expect(hrefOf(second, "Newest entries")).toBe("/dashboard/audit-log?correlationId=corr-1");
  });

  it("shows the newest page for a cursor it did not write", async () => {
    signIn(operator);
    await append({ toolName: "clients.create" });

    const html = await render({ before: "<script>" });

    expect(html).toContain(">Client created</h3>");
    expect(html).not.toContain("Newest entries</a>");
  });
});
