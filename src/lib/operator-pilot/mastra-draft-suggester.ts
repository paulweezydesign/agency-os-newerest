import type { MastraModelConfig } from "@mastra/core/llm";
import type { AgentExecutionOptions } from "@mastra/core/agent";
import { noopLogger } from "@mastra/core/logger";
import { createBoundedNurture } from "@/mastra/agents/bounded-nurture";
import type { DraftSuggester } from "./draft-suggester";
import { suggestionContent } from "./pilot";

/** Only an explicitly approved, server-selected provider adapter may supply model. */
export const createMastraDraftSuggester = (
  modelId: string,
  model: MastraModelConfig,
  providerOptions?: AgentExecutionOptions["providerOptions"],
): DraftSuggester => ({
  modelId,
  suggest: async (input, signal) => {
    signal.throwIfAborted();
    const agent = createBoundedNurture(model);
    // Provider failures can contain request data. The lead's audit history is the
    // record; never emit raw SDK errors or credential-bearing config.
    agent.__setLogger(noopLogger);
    const result = await agent.generate(JSON.stringify(input), {
      maxSteps: 1, maxProcessorRetries: 0, errorProcessors: [], abortSignal: signal,
      providerOptions,
      toolChoice: "none", modelSettings: { maxOutputTokens: 1500, maxRetries: 0 },
      structuredOutput: { schema: suggestionContent, errorStrategy: "strict" },
    });
    signal.throwIfAborted();
    if (result.error || result.tripwire || result.finishReason !== "stop") {
      throw new Error("Nurture response did not complete");
    }
    return result.object;
  },
});
