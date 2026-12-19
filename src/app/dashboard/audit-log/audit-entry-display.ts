import { formatUsd } from "@/app/dashboard/projects/[projectId]/deposit-display";
import type { AgentActionLog } from "@/lib/agent-action-logs/schemas";

const ACTION_LABELS: Record<string, string> = {
  "clients.create": "Client created",
  "clientPipeline.run": "Client pipeline run",
  "deposits.credit": "Deposit credited",
  "deposits.markProcessing": "Deposit payment processing",
  "deposits.markFailed": "Deposit payment failed",
  "projects.create": "Project created",
  "projects.recordSpend": "Spend recorded",
  "projects.bindGithubRepo": "GitHub repo bound",
  "tasks.create": "Task created",
  "tasks.update": "Task updated",
};

// The Stripe webhook files each entry under what its event asked for. These
// outcomes did something else: credited nothing new, or refused the event.
const DEPOSIT_OUTCOME_LABELS: Record<string, string> = {
  already_credited: "Deposit already credited",
  mismatch: "Deposit refused: Checkout Session does not match its request",
};

const isDepositEntry = (entry: AgentActionLog): boolean => entry.toolName.startsWith("deposits.");

/** A plain-words name for what the entry did, or its raw tool name when it has none. */
export const describeAuditAction = (entry: AgentActionLog): string => {
  const outcome = isDepositEntry(entry) ? (entry.output as { outcome?: unknown } | null)?.outcome : undefined;
  const byOutcome = typeof outcome === "string" ? DEPOSIT_OUTCOME_LABELS[outcome] : undefined;
  return byOutcome ?? ACTION_LABELS[entry.toolName] ?? entry.toolName;
};

/**
 * The name or title of what the entry saved, when its output carries one, or
 * the amount of a Deposit entry.
 */
export const describeAuditSubject = (entry: AgentActionLog): string | null => {
  const { output } = entry;
  if (!output || typeof output !== "object") {
    return null;
  }
  const record = output as Record<string, unknown>;
  for (const key of ["name", "title"]) {
    const value = record[key];
    if (typeof value === "string" && value.trim().length > 0) {
      return value;
    }
  }
  // Every Deposit is in US dollars, so its entry names no currency.
  if (isDepositEntry(entry) && typeof record.amount === "number") {
    return formatUsd(record.amount);
  }
  return null;
};

/**
 * The Client the entry concerns. Client creation entries written before
 * entries stored a clientId carry it only as the id of their output.
 */
export const auditClientId = (entry: AgentActionLog): string | null => {
  if (entry.clientId) {
    return entry.clientId;
  }
  if (entry.toolName !== "clients.create") {
    return null;
  }
  const id = (entry.output as { id?: unknown } | null)?.id;
  return typeof id === "string" && id.length > 0 ? id : null;
};

export const formatAuditJson = (value: unknown): string => {
  try {
    return JSON.stringify(value, null, 2) ?? "Nothing was recorded.";
  } catch {
    return String(value);
  }
};
