import { describe, expect, it, vi } from "vitest";
import type { AuthSession } from "@/lib/auth/session-context";
import {
  createInMemoryAgentActionLogRepository,
  InvalidAgentActionLogCursorError,
  type AgentActionLogRepository,
} from "./agent-action-log-repository";
import {
  AUDIT_LOG_PAGE_SIZE,
  formatAuditLogCursor,
  handleListAuditLog,
  parseAuditLogCursor,
} from "./audit-log-api";

const session = (role: string, tenantId = "tenant-a"): AuthSession => ({ user: { id: "user-1", role, tenantId } });
const empty = { entries: [], older: null };

const append = (logs: AgentActionLogRepository, tenantId: string, toolName: string, correlationId = "corr-1") =>
  logs.append({ tenantId, agentName: "admin", toolName, input: {}, output: {}, status: "success", correlationId });

describe("handleListAuditLog", () => {
  it.each([
    ["an anonymous caller", null, 401],
    ["a Client", session("client"), 403],
    ["an unknown role", session("viewer"), 403],
    ["a session with no tenant", { user: { id: "user-1", role: "admin", tenantId: "" } }, 403],
  ] as const)("refuses %s without reading the log", async (_who, caller, status) => {
    const listPage = vi.fn();

    const result = await handleListAuditLog({ session: caller, actionLogs: { listPage }, query: {} });

    expect(result.status).toBe(status);
    expect(listPage).not.toHaveBeenCalled();
  });

  it.each(["admin", "agent-operator"])("reads the newest page of the session's tenant for an %s", async (role) => {
    const logs = createInMemoryAgentActionLogRepository();
    await append(logs, "tenant-a", "clients.create");
    await append(logs, "tenant-b", "projects.create");
    const listPage = vi.spyOn(logs, "listPage");

    const result = await handleListAuditLog({ session: session(role), actionLogs: logs, query: { correlationId: "" } });

    expect(listPage).toHaveBeenCalledWith({ tenantId: "tenant-a", limit: AUDIT_LOG_PAGE_SIZE, correlationId: undefined, before: undefined });
    expect(result).toEqual({ status: 200, body: {
      entries: [expect.objectContaining({ tenantId: "tenant-a", toolName: "clients.create" })],
      correlationId: undefined, newest: true, olderCursor: null,
    } });
  });

  it("pages 50 at a time and reads the older page from the cursor it gave", async () => {
    const logs = createInMemoryAgentActionLogRepository();
    for (let index = 1; index <= AUDIT_LOG_PAGE_SIZE + 2; index++) await append(logs, "tenant-a", `t${index}`);

    const first = await handleListAuditLog({ session: session("admin"), actionLogs: logs, query: {} });
    if (first.status !== 200) throw new Error("expected a page");
    const second = await handleListAuditLog({ session: session("admin"), actionLogs: logs, query: { before: first.body.olderCursor! } });
    if (second.status !== 200) throw new Error("expected a page");

    expect(first.body.entries).toHaveLength(AUDIT_LOG_PAGE_SIZE);
    expect(first.body.entries[0]!.toolName).toBe("t52");
    expect(first.body.olderCursor).toBe(formatAuditLogCursor(first.body.entries[49]!));
    expect(second.body.entries.map((entry) => entry.toolName)).toEqual(["t2", "t1"]);
    expect(second.body.newest).toBe(false);
    expect(second.body.olderCursor).toBeNull();
  });

  it("filters by the trimmed correlation id and keeps the filter", async () => {
    const logs = createInMemoryAgentActionLogRepository();
    await append(logs, "tenant-a", "tasks.create", "corr-1");
    await append(logs, "tenant-a", "tasks.update", "corr-2");

    const result = await handleListAuditLog({ session: session("admin"), actionLogs: logs, query: { correlationId: "  corr-2 " } });

    expect(result).toMatchObject({ status: 200, body: { correlationId: "corr-2", entries: [{ toolName: "tasks.update" }] } });
  });

  it.each([
    ["text that is no cursor", { before: "drop-table" }],
    ["a time that does not exist", { before: "2026-02-30T09:30:00.000Z_abc" }],
    ["a repeated parameter", { before: ["2026-12-14T09:30:00.000Z_abc", "2026-12-14T09:30:00.000Z_def"] }],
  ])("shows the newest page for %s", async (_what, query) => {
    const listPage = vi.fn().mockResolvedValue(empty);

    const result = await handleListAuditLog({ session: session("admin"), actionLogs: { listPage }, query });

    expect(listPage).toHaveBeenCalledWith(expect.objectContaining({ before: undefined }));
    expect(result).toMatchObject({ status: 200, body: { newest: true } });
  });

  it("shows the newest page when the store cannot use the cursor", async () => {
    const listPage = vi.fn()
      .mockRejectedValueOnce(new InvalidAgentActionLogCursorError())
      .mockResolvedValue(empty);

    const result = await handleListAuditLog({ session: session("admin"), actionLogs: { listPage },
      query: { before: "2026-12-14T09:30:00.000Z_not-an-object-id" } });

    expect(listPage).toHaveBeenNthCalledWith(1, expect.objectContaining({ before: { timestamp: "2026-12-14T09:30:00.000Z", id: "not-an-object-id" } }));
    expect(listPage).toHaveBeenNthCalledWith(2, expect.objectContaining({ before: undefined }));
    expect(result).toMatchObject({ status: 200, body: { newest: true } });
  });

  it("lets any other failure of the store through", async () => {
    const listPage = vi.fn().mockRejectedValue(new Error("database unavailable"));

    await expect(handleListAuditLog({ session: session("admin"), actionLogs: { listPage }, query: {} }))
      .rejects.toThrow("database unavailable");
  });
});

describe("audit log cursor", () => {
  it("reads back what it wrote", () => {
    const cursor = { timestamp: "2026-12-14T09:30:05.120Z", id: "675d4a2f9c1e8b0012345678" };

    expect(parseAuditLogCursor(formatAuditLogCursor(cursor))).toEqual(cursor);
  });

  it.each([undefined, "", "2026-12-14T09:30:05.120Z", "2026-12-14T09:30:05Z_abc", "2026-12-14T09:30:05.120Z_a b",
    `2026-12-14T09:30:05.120Z_${"a".repeat(65)}`])("refuses %j", (value) => {
    expect(parseAuditLogCursor(value)).toBeUndefined();
  });
});
