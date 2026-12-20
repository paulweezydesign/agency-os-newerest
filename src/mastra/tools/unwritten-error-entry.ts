/**
 * A failed call's error entry that could not be written is only logged, so the
 * agent still gets the call's own error. Only the class: a database error
 * message can carry a host.
 */
export const logUnwrittenErrorEntry =
  (agentName: string, toolName: string, correlationId: string) =>
  (error: unknown): void => {
    console.error(
      `[agents] ${agentName} ${toolName} failed and its error entry was not written (correlation ${correlationId}): ${
        error instanceof Error ? error.name : "unknown error"
      }`,
    );
  };
