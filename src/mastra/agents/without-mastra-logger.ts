import { noopLogger } from "@mastra/core/logger";

/**
 * Provider failures can contain request data (URL, response headers and body,
 * the prompt). AgencyOS's own `[agents] … chat failed: <class>` line is the
 * only record of a failed chat, so Mastra's default console logger is silenced.
 * Registered as a primitive, the no-op logger also reaches the model wrapper
 * Mastra builds for each call, which logs a broken response stream with a
 * logger of its own; setting only the agent's logger leaves that one on.
 */
export const withoutMastraLogger = <T extends { __registerPrimitives(primitives: { logger: typeof noopLogger }): void }>(
  agent: T,
): T => {
  agent.__registerPrimitives({ logger: noopLogger });
  return agent;
};
