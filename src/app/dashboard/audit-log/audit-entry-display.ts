import type { AgentActionLog } from "@/lib/agent-action-logs/schemas";

const ACTION_LABELS: Record<string, string> = {
  "clients.create": "Client created",
  "clientPipeline.run": "Client pipeline run",
  "projects.create": "Project created",
  "projects.recordSpend": "Spend recorded",
  "projects.bindGithubRepo": "GitHub repo bound",
  "tasks.create": "Task created",
  "tasks.update": "Task updated",
};

/** A plain-words name for the action, or the raw tool name when it has none. */
export const describeAuditAction = (toolName: string): string =>
  ACTION_LABELS[toolName] ?? toolName;

/** The name or title of what the entry saved, when its output carries one. */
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
