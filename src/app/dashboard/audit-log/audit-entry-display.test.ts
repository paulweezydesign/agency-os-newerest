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
    expect(describeAuditAction(log({ toolName: "clients.create" }))).toBe("Client created");
    expect(describeAuditAction(log({ toolName: "projects.create" }))).toBe("Project created");
    expect(describeAuditAction(log({ toolName: "github.openPr" }))).toBe("github.openPr");
  });

  it("finds a name or title in the output", () => {
    expect(describeAuditSubject(log({ output: { name: "Acme" } }))).toBe("Acme");
    expect(describeAuditSubject(log({ output: { title: "Fix nav" } }))).toBe("Fix nav");
    expect(describeAuditSubject(log({ output: "done" }))).toBeNull();
    expect(describeAuditSubject(log({ output: null }))).toBeNull();
  });

  it("names the spend, GitHub and client pipeline writes too", () => {
    expect(describeAuditAction(log({ toolName: "projects.recordSpend" }))).toBe("Spend recorded");
    expect(describeAuditAction(log({ toolName: "projects.bindGithubRepo" }))).toBe("GitHub repo bound");
    expect(describeAuditAction(log({ toolName: "clientPipeline.run" }))).toBe("Client pipeline run");
  });

  it("names the Stripe webhook's Deposit entries by what happened, with the amount credited", () => {
    const deposit = (toolName: string, output: unknown) => log({ agentName: "stripe-webhook", toolName, output });
    const credited = deposit("deposits.credit", { outcome: "credited", amount: 1250.5, depositTotal: 1550.5 });
    const again = deposit("deposits.credit", { outcome: "already_credited", amount: 1250.5, depositTotal: 1550.5 });

    expect([describeAuditAction(credited), describeAuditSubject(credited)]).toEqual(["Deposit credited", "$1,250.50"]);
    expect([describeAuditAction(again), describeAuditSubject(again)]).toEqual(["Deposit already credited", "$1,250.50"]);
    expect(describeAuditAction(deposit("deposits.markProcessing", { outcome: "payment_processing" }))).toBe(
      "Deposit payment processing",
    );
    expect(describeAuditAction(deposit("deposits.markFailed", { outcome: "payment_failed" }))).toBe(
      "Deposit payment failed",
    );
    // A session that does not match its request is filed under what its event asked for.
    for (const toolName of ["deposits.credit", "deposits.markProcessing", "deposits.markFailed"]) {
      const refused = deposit(toolName, { outcome: "mismatch" });
      expect(describeAuditAction(refused)).toBe("Deposit refused: Checkout Session does not match its request");
      expect(describeAuditSubject(refused)).toBeNull();
    }
  });

  it("reads an outcome or an amount only on a Deposit entry", () => {
    expect(describeAuditAction(log({ toolName: "tasks.update", output: { outcome: "mismatch" } }))).toBe("Task updated");
    expect(describeAuditSubject(log({ toolName: "projects.recordSpend", output: { amount: 250 } }))).toBeNull();
    expect(describeAuditSubject(log({ toolName: "deposits.credit", output: { amount: "250" } }))).toBeNull();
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
