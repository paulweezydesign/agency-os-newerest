import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { auth } from "@/auth";
import {
  createInMemoryAgentActionLogRepository,
  type AgentActionLogRepository,
} from "@/lib/agent-action-logs/agent-action-log-repository";
import type { AuthSession } from "@/lib/auth/session-context";

const mocks = vi.hoisted(() => ({
  logs: undefined as AgentActionLogRepository | undefined,
}));

vi.mock("@/auth", () => ({ auth: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`redirect:${to}`);
  }),
}));
vi.mock("@/lib/agent-action-logs/get-agent-action-log-repository", () => ({
  getAgentActionLogRepository: async () => mocks.logs!,
}));

import AuditLogPage from "./page";

const operator: AuthSession = {
  user: { id: "user-operator", role: "agent-operator", tenantId: "tenant-a" },
};

const signIn = (session: AuthSession) => {
  vi.mocked(auth as unknown as () => Promise<AuthSession>).mockResolvedValue(session);
};

const render = async (correlationId?: string) =>
  renderToStaticMarkup(
    await AuditLogPage({ searchParams: Promise.resolve({ correlationId }) }),
  );

describe("audit log page", () => {
  beforeEach(async () => {
    mocks.logs = createInMemoryAgentActionLogRepository();
    await mocks.logs.append({
      tenantId: "tenant-a",
      agentName: "agent-operator",
      toolName: "clients.create",
      input: { name: "Acme Co" },
      output: { id: "client-1", name: "Acme Co" },
      status: "success",
      correlationId: "corr-client",
    });
    await mocks.logs.append({
      tenantId: "tenant-a",
      agentName: "agent-operator",
      toolName: "projects.create",
      input: { clientId: "client-1", name: "Website" },
      output: { id: "project-1", name: "Website" },
      status: "success",
      correlationId: "corr-project",
      projectId: "project-1",
    });
    await mocks.logs.append({
      tenantId: "tenant-b",
      agentName: "agent-operator",
      toolName: "clients.create",
      input: { name: "Other Tenant Co" },
      output: { id: "client-9", name: "Other Tenant Co" },
      status: "success",
      correlationId: "corr-other",
    });
  });

  it("sends a signed-out visitor to sign in", async () => {
    signIn(null);
    await expect(render()).rejects.toThrow("redirect:/signin");
  });

  it("shows the tenant's Client and Project entries with links", async () => {
    signIn(operator);
    const html = await render();

    expect(html).toContain("Audit log");
    expect(html).toContain("Client created");
    expect(html).toContain('href="/dashboard/clients/client-1"');
    expect(html).toContain("Project created");
    expect(html).toContain('href="/dashboard/projects/project-1"');
    expect(html).toContain('href="/dashboard/audit-log?correlationId=corr-project"');
    expect(html).not.toContain("Other Tenant Co");
  });

  it("narrows to one correlation ID", async () => {
    signIn(operator);
    const html = await render("corr-project");

    expect(html).toContain("Project created");
    expect(html).not.toContain("Client created");
    expect(html).toContain("Show all entries");
  });

  it("says so when there is nothing yet", async () => {
    signIn({ user: { id: "u", role: "admin", tenantId: "tenant-empty" } });
    expect(await render()).toContain("No audit entries yet.");
  });
});
