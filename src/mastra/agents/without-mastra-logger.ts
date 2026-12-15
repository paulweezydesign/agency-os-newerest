import { noopLogger } from "@mastra/core/logger";

/**
 * Provider failures can contain request data (URL, response headers and body,
 * the prompt). AgencyOS's own `[agents] … chat failed: <class>` line is the
 * only record of a failed chat, so Mastra's default console logger is silenced.
 */
export const withoutMastraLogger = <T extends { __setLogger: (logger: typeof noopLogger) => void }>(
  agent: T,
): T => {
  agent.__setLogger(noopLogger);
  return agent;
};
