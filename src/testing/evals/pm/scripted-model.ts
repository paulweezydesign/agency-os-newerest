import type {
  LanguageModelV2,
  LanguageModelV2Content,
  LanguageModelV2StreamPart,
} from "@ai-sdk/provider";

/** One model step: tool calls to make, or a final reply. */
export type ScriptedStep =
  | { tools: { name: string; input: Record<string, unknown> }[] }
  | { text: string };

/**
 * A stand-in model that plays steps in order, for testing the eval harness
 * without OpenAI. A step may be a function, to use ids only known at run time.
 */
export const scriptedModel = (
  steps: (ScriptedStep | (() => Promise<ScriptedStep> | ScriptedStep))[],
): LanguageModelV2 => {
  let at = 0;
  const nextStep = async (): Promise<ScriptedStep> => {
    const step = steps[at++];
    if (!step) return { text: "(script ended)" };
    return typeof step === "function" ? step() : step;
  };
  const toContent = (step: ScriptedStep): LanguageModelV2Content[] =>
    "text" in step
      ? [{ type: "text", text: step.text }]
      : step.tools.map((t, i) => ({
          type: "tool-call",
          toolCallId: `call-${at}-${i}`,
          toolName: t.name,
          input: JSON.stringify(t.input),
        }));
  const usage = { inputTokens: 1, outputTokens: 1, totalTokens: 2 };

  return {
    specificationVersion: "v2",
    provider: "scripted",
    modelId: "scripted",
    supportedUrls: {},
    doGenerate: async () => {
      const step = await nextStep();
      return {
        content: toContent(step),
        finishReason: "text" in step ? "stop" : "tool-calls",
        usage,
        warnings: [],
      };
    },
    doStream: async () => {
      const step = await nextStep();
      const parts: LanguageModelV2StreamPart[] = [{ type: "stream-start", warnings: [] }];
      if ("text" in step) {
        parts.push(
          { type: "text-start", id: "t" },
          { type: "text-delta", id: "t", delta: step.text },
          { type: "text-end", id: "t" },
        );
      } else {
        for (const c of toContent(step)) parts.push(c as LanguageModelV2StreamPart);
      }
      parts.push({ type: "finish", finishReason: "text" in step ? "stop" : "tool-calls", usage });
      return {
        stream: new ReadableStream<LanguageModelV2StreamPart>({
          start: (controller) => {
            for (const p of parts) controller.enqueue(p);
            controller.close();
          },
        }),
      };
    },
  };
};
