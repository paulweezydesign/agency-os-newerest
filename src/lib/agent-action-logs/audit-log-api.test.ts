import { describe, expect, it } from "vitest";
import type { AuthSession } from "@/lib/auth/session-context";
import { createInMemoryAgentActionLogRepository } from "./agent-action-log-repository";
import { AUDIT_LOG_PAGE_SIZE, handleListAuditLog } from "./audit-log-api";
import type { AgentActionLogCreateInput } from "./schemas";

const operatorSession: AuthSession = {
  user: { id: "user-operator", role: "agent-operator", tenantId: "tenant-a" },
};

const clientRoleSession: AuthSession = {
  user: { id: "user-client", role: "client", tenantId: "tenant-a" },
};

const entry = (
  overrides: Partial<AgentActionLogCreateInput> = {},
): AgentActionLogCreateInput => ({
  tenantId: "tenant-a",
  agentName: "agent-operator",
  toolName: "clients.create",
  input: {},
  output: {},
  status: "success",
  correlationId: "corr-1",
  ...overrides,
});

describe("audit log API handler", () => {
  it("lists only the operator's tenant, newest first", async () => {
    const actionLogs = createInMemoryAgentActionLogRepository();
    await actionLogs.append(entry({ toolName: "clients.create", correlationId: "a" }));
    await actionLogs.append(entry({ tenantId: "tenant-b", correlationId: "other" }));
    await actionLogs.append(entry({ toolName: "projects.create", correlationId: "b" }));

    const result = await handleListAuditLog({ session: operatorSession, actionLogs });

    expect(result.status).toBe(200);
    if (result.status !== 200) throw new Error("expected success");
    expect(result.body.map((log) => log.tenantId)).toEqual(["tenant-a", "tenant-a"]);
    expect(result.body.map((log) => log.correlationId).sort()).toEqual(["a", "b"]);
    const times = result.body.map((log) => log.timestamp);
    expect([...times].sort().reverse()).toEqual(times);
  });

  it("shows at most one page of entries", async () => {
    const actionLogs = createInMemoryAgentActionLogRepository();
    for (let i = 0; i < AUDIT_LOG_PAGE_SIZE + 5; i += 1) {
      await actionLogs.append(entry({ correlationId: `corr-${i}` }));
    }

    const result = await handleListAuditLog({ session: operatorSession, actionLogs });

    expect(result.status === 200 && result.body.length).toBe(AUDIT_LOG_PAGE_SIZE);
  });

  it("filters to one correlation ID within the tenant", async () => {
    const actionLogs = createInMemoryAgentActionLogRepository();
    await actionLogs.append(entry({ correlationId: "wanted", toolName: "tasks.create" }));
    await actionLogs.append(entry({ correlationId: "other" }));
    await actionLogs.append(entry({ tenantId: "tenant-b", correlationId: "wanted" }));

    const result = await handleListAuditLog({
      session: operatorSession,
      actionLogs,
      correlationId: "  wanted ",
    });

    expect(result.status).toBe(200);
    if (result.status !== 200) throw new Error("expected success");
    expect(result.body).toHaveLength(1);
    expect(result.body[0]).toMatchObject({ tenantId: "tenant-a", toolName: "tasks.create" });
  });

  it("refuses signed-out and client-role sessions", async () => {
    const actionLogs = createInMemoryAgentActionLogRepository();
    await actionLogs.append(entry());

    expect(await handleListAuditLog({ session: null, actionLogs })).toEqual({
      status: 401,
      body: { error: "Unauthorized" },
    });
    expect(await handleListAuditLog({ session: clientRoleSession, actionLogs })).toEqual({
      status: 403,
      body: { error: "Forbidden" },
    });
  });
});
