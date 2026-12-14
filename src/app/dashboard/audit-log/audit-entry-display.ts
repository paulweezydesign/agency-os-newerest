import type { AgentActionLog } from "@/lib/agent-action-logs/schemas";

const ACTION_LABELS: Record<string, string> = {
  "clients.create": "Client created",
  "projects.create": "Project created",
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

/** Where the subject lives in the dashboard, when it has a page there. */
export const auditSubjectHref = (entry: AgentActionLog): string | null => {
  if (entry.toolName === "clients.create") {
    const id = (entry.output as { id?: unknown } | null)?.id;
    return typeof id === "string" ? `/dashboard/clients/${id}` : null;
  }
  return entry.projectId ? `/dashboard/projects/${entry.projectId}` : null;
};

export const formatAuditJson = (value: unknown): string => {
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
};
