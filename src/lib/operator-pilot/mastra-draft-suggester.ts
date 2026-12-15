import type { MastraModelConfig } from "@mastra/core/llm";
import type { AgentExecutionOptions } from "@mastra/core/agent";
import { noopLogger } from "@mastra/core/logger";
import { z } from "zod";
import { createBoundedNurture } from "@/mastra/agents/bounded-nurture";
import type { DraftSuggester } from "./draft-suggester";
import { PilotFault } from "./report";

// OpenAI's strict structured output supports only `pattern` and `format` on strings and
// rejects a schema that carries other string keywords. The request therefore asks for
// plain strings; the caller checks the pilot's length limits on the response.
const responseShape = z.strictObject({
  subject: z.string().describe("Email subject line. At most 160 characters."),
  body: z.string().describe("Plain-text email body. At most 4000 characters."),
});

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
    // As a primitive the logger also reaches Mastra's model wrapper, which has its own.
    agent.__registerPrimitives({ logger: noopLogger });
    // Name each field: nothing else about the lead, such as its email, can ride along.
    const { name, score, route, reason } = input;
    const result = await agent.generate(JSON.stringify({ name, score, route, reason }), {
      maxSteps: 1, maxProcessorRetries: 0, errorProcessors: [], abortSignal: signal,
      providerOptions,
      toolChoice: "none", modelSettings: { maxOutputTokens: 1500, maxRetries: 0 },
      structuredOutput: { schema: responseShape, errorStrategy: "strict" },
    });
    signal.throwIfAborted();
    if (result.error || result.tripwire || result.finishReason !== "stop") {
      // Keep the provider error as the cause: the server log names its class and status.
      throw new PilotFault("Nurture response did not complete", { cause: result.error });
    }
    return result.object;
  },
});
