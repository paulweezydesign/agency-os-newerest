import { describe, expect, it } from "vitest";
import type { AgentActionLog } from "@/lib/agent-action-logs/schemas";
import {
  auditSubjectHref,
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

  it("links a Client entry to its Client and others to their Project", () => {
    expect(auditSubjectHref(log({ output: { id: "c1" } }))).toBe("/dashboard/clients/c1");
    expect(
      auditSubjectHref(log({ toolName: "tasks.create", projectId: "p1" })),
    ).toBe("/dashboard/projects/p1");
    expect(auditSubjectHref(log({ toolName: "tasks.create" }))).toBeNull();
  });

  it("prints JSON, falling back to text for values it cannot", () => {
    expect(formatAuditJson({ a: 1 })).toBe('{\n  "a": 1\n}');
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    expect(formatAuditJson(loop)).toBe("[object Object]");
  });
});
