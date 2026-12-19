import { randomUUID } from "node:crypto";
import type { MastraModelConfig } from "@mastra/core/llm";
import { RequestContext } from "@mastra/core/request-context";
import { toChatInput, type ChatTurn } from "@/lib/agents/project-manager-chat-api";
import { createProjectManagerAgent } from "@/mastra/agents/project-manager";
import type { CheckResult } from "./checks";
import { createTeammateToneScorer, TEAMMATE_TONE_ID, toScorer, type ScoredRun } from "./scorers";
import type { Scenario } from "./scenarios";
import { buildWorld, EVAL_TENANT, type ToolCall, type World } from "./world";

type ToolChunk = {
  payload?: { toolCallId?: string; toolName?: string; args?: unknown; result?: unknown };
};
type ContentPart = {
  type?: string;
  toolCallId?: string;
  output?: { type?: string; value?: unknown };
  error?: unknown;
};
type Step = { toolCalls?: ToolChunk[]; toolResults?: ToolChunk[]; content?: ContentPart[] };

const isErrorResult = (output: unknown) =>
  output instanceof Error ||
  (typeof output === "object" && output !== null && (output as { error?: unknown }).error === true);

/**
 * Every tool call the model made in this turn, from Mastra's steps: calls
 * refused by input validation and calls whose tool threw count too, as errors.
 */
const toolCallsOf = (result: { steps?: unknown[] }): ToolCall[] =>
  ((result.steps ?? []) as Step[]).flatMap((step) =>
    (step.toolCalls ?? []).map(({ payload }): ToolCall => {
      const id = payload?.toolCallId;
      const input = (payload?.args ?? {}) as Record<string, unknown>;
      const projectId = typeof input.projectId === "string" ? input.projectId : undefined;
      const base = { toolName: payload?.toolName ?? "unknown", input, projectId };

      const done = (step.toolResults ?? []).find((r) => r.payload?.toolCallId === id);
      if (done) {
        const output = done.payload?.result;
        return {
          ...base,
          output: output instanceof Error ? { error: output.message } : output,
          status: isErrorResult(output) ? "error" : "success",
        };
      }
      // A tool that throws leaves no toolResult, only an error part in the step's content.
      const part = (step.content ?? []).find(
        (c) => c.toolCallId === id && (c.type === "tool-result" || c.type === "tool-error"),
      );
      const detail = part?.output?.value ?? part?.error ?? "the tool returned no result";
      return {
        ...base,
        output: { error: detail instanceof Error ? detail.message : detail },
        status: "error",
      };
    }),
  );

export type ScenarioRun = {
  scenarioId: string;
  pass: boolean;
  checks: CheckResult[];
  transcript: { operator: string; reply: string; tools: Pick<ToolCall, "toolName" | "input" | "status">[] }[];
  /** Model-graded scores beside the checks, such as teammate tone, 0 to 1. */
  scores: Record<string, { score: number; reason: string }>;
  /** Set when a turn threw (the model call failed), so no check ran. */
  error?: string;
  ms: number;
};

export type RunOptions = {
  /** A model id such as "openai/gpt-4o-mini", or a stand-in model for tests. */
  model: MastraModelConfig | ((world: World) => MastraModelConfig);
  /** The model that grades the teammate-tone score; leave out to skip that score. */
  judge?: MastraModelConfig;
};

/**
 * Plays a scenario against a fresh in-memory AgencyOS, the way the dashboard chat
 * does: each turn sends the earlier turns as history, with the same request context.
 */
export const runScenario = async (
  scenario: Scenario,
  { model, judge }: RunOptions,
): Promise<ScenarioRun> => {
  const started = Date.now();
  const world = await buildWorld(scenario.seed);
  const agent = createProjectManagerAgent({
    ...world.deps,
    model: typeof model === "function" ? model(world) : model,
  });

  const history: ChatTurn[] = [];
  const replies: string[] = [];
  const callsByTurn: ToolCall[][] = [];
  const transcript: ScenarioRun["transcript"] = [];
  const correlationId = `eval-${scenario.id}-${randomUUID()}`;

  try {
    for (const message of scenario.turns) {
      const requestContext = new RequestContext();
      requestContext.set("tenantId", EVAL_TENANT);
      requestContext.set("correlationId", correlationId);
      const result = await agent.generate(toChatInput({ message, history }), { requestContext });
      const text = result.text;
      const calls = toolCallsOf(result);
      replies.push(text);
      callsByTurn.push(calls);
      transcript.push({
        operator: message,
        reply: text,
        tools: calls.map(({ toolName, input, status }) => ({ toolName, input, status })),
      });
      history.push({ role: "user", content: message });
      if (text.trim()) history.push({ role: "assistant", content: text });
    }
  } catch (error) {
    return {
      scenarioId: scenario.id,
      pass: false,
      checks: [],
      scores: {},
      transcript,
      error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
      ms: Date.now() - started,
    };
  }

  // Every check runs as a Mastra scorer over the finished conversation.
  const scored: ScoredRun = { input: scenario.turns, output: { world, replies, callsByTurn } };
  const checks: CheckResult[] = [];
  for (const check of scenario.checks) {
    try {
      const result = await toScorer(check).run(scored);
      checks.push({
        name: check.name,
        pass: result.score === 1,
        ...(result.score === 1 ? {} : { detail: result.reason ?? "" }),
      });
    } catch (error) {
      checks.push({ name: check.name, pass: false, detail: `scorer failed: ${String(error)}` });
    }
  }
  const scores: ScenarioRun["scores"] = {};
  if (judge) {
    try {
      const tone = await createTeammateToneScorer(judge).run(scored);
      scores[TEAMMATE_TONE_ID] = { score: Number(tone.score), reason: tone.reason ?? "" };
    } catch {
      // A failed grading call leaves the score out; the checks still stand.
    }
  }
  return {
    scenarioId: scenario.id,
    pass: checks.every((c) => c.pass),
    checks,
    scores,
    transcript,
    ms: Date.now() - started,
  };
};
