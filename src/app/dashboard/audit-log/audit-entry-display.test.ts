import { describe, expect, it } from "vitest";
import type { AgentActionLog } from "@/lib/agent-action-logs/schemas";
import {
  auditClientId,
  describeAuditAction,
  describeAuditSubject,
  formatAuditJson,
} from "./audit-entry-display";

const log = (overrides: Partial<AgentActionLog>): AgentActionLog => ({
  id: "log-1",
  tenantId: "tenant-a",
  agentName: "agent-operator",
  toolName: "clients.create",
  input: {},
  output: {},
  status: "success",
  correlationId: "corr-1",
  timestamp: "2026-12-14T00:00:00.000Z",
  ...overrides,
});

describe("audit entry display", () => {
  it("names known actions in plain words and passes others through", () => {
    expect(describeAuditAction("clients.create")).toBe("Client created");
    expect(describeAuditAction("projects.create")).toBe("Project created");
    expect(describeAuditAction("github.openPr")).toBe("github.openPr");
  });

  it("finds a name or title in the output", () => {
    expect(describeAuditSubject(log({ output: { name: "Acme" } }))).toBe("Acme");
    expect(describeAuditSubject(log({ output: { title: "Fix nav" } }))).toBe("Fix nav");
    expect(describeAuditSubject(log({ output: "done" }))).toBeNull();
    expect(describeAuditSubject(log({ output: null }))).toBeNull();
  });

  it("names the spend, GitHub and client pipeline writes too", () => {
    expect(describeAuditAction("projects.recordSpend")).toBe("Spend recorded");
    expect(describeAuditAction("projects.bindGithubRepo")).toBe("GitHub repo bound");
    expect(describeAuditAction("clientPipeline.run")).toBe("Client pipeline run");
  });

  it("finds the Client in the entry, or in the output of an older Client creation entry", () => {
    expect(auditClientId(log({ clientId: "c2", output: { id: "c1" } }))).toBe("c2");
    expect(auditClientId(log({ output: { id: "c1" } }))).toBe("c1");
    expect(auditClientId(log({ toolName: "tasks.create", output: { id: "t1" } }))).toBeNull();
    expect(auditClientId(log({ output: "done" }))).toBeNull();
    expect(auditClientId(log({ output: { id: 7 } }))).toBeNull();
  });

  it("prints JSON, falling back to text for values it cannot", () => {
    expect(formatAuditJson({ a: 1 })).toBe('{\n  "a": 1\n}');
    expect(formatAuditJson(undefined)).toBe("Nothing was recorded.");
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    expect(formatAuditJson(loop)).toBe("[object Object]");
  });
});
