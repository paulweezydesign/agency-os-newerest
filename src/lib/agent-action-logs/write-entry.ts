import type { AgentActionLogRepository } from "./agent-action-log-repository";
import type { AgentActionLogCreateInput } from "./schemas";

/**
 * Who made a write, for its audit entry. A person's write passes both; a seed
 * or other system write passes neither and leaves no entry.
 */
export type WriteActor =
  | { actorName: string; correlationId: string }
  | { actorName?: undefined; correlationId?: undefined };

/**
 * The record was written but its audit entry was not. `undone` says whether
 * the write was taken back, so a retry repeats nothing, or is still stored.
 */
export class AuditEntryNotWrittenError extends Error {
  constructor(
    readonly toolName: string,
    readonly undone: boolean,
    cause: unknown,
  ) {
    super(
      undone
        ? "Nothing was saved because the audit log could not be written. Try again."
        : "The change was saved, but the audit log could not be written. Tell an administrator before repeating it.",
      { cause },
    );
    this.name = "AuditEntryNotWrittenError";
  }
}

/** A write named its actor, but the service was built without an audit log. */
export class AuditLogNotConfiguredError extends Error {
  constructor() {
    super("This service was built without an audit log");
    this.name = "AuditLogNotConfiguredError";
  }
}

type WriteEntry = Omit<
  AgentActionLogCreateInput,
  "agentName" | "correlationId" | "status"
>;

/**
 * Appends the success entry for a write that is already stored. When the
 * entry cannot be written, runs `undo` and throws AuditEntryNotWrittenError,
 * so the caller is never told the write succeeded without an entry. A service
 * built without a log refuses an actor's write the same way.
 */
export const appendWriteEntry = async (
  actionLogs: AgentActionLogRepository | undefined,
  actor: { actorName?: string; correlationId?: string },
  entry: WriteEntry,
  undo?: () => Promise<unknown>,
): Promise<void> => {
  if (actor.actorName === undefined || actor.correlationId === undefined) {
    return;
  }

  try {
    if (!actionLogs) {
      throw new AuditLogNotConfiguredError();
    }

    await actionLogs.append({
      ...entry,
      agentName: actor.actorName,
      correlationId: actor.correlationId,
      status: "success",
    });
  } catch (error) {
    const undone = undo ? await undo().then(() => true, () => false) : false;
    // Only the error's class: a database error message can carry a host.
    console.error(
      `[audit] ${entry.toolName} for ${entry.taskId ?? entry.projectId ?? entry.clientId ?? "unknown record"} (correlation ${
        actor.correlationId
      }) has no audit entry and was ${undone ? "undone" : "kept"}: ${
        error instanceof Error ? error.name : "unknown error"
      }`,
    );
    throw new AuditEntryNotWrittenError(entry.toolName, undone, error);
  }
};
