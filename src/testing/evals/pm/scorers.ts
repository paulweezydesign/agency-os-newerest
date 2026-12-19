import { createScorer } from "@mastra/core/evals";
import type { MastraModelConfig } from "@mastra/core/llm";
import { z } from "zod";
import type { Check, CheckResult, Outcome } from "./checks";

/** A scenario's finished conversation, as Mastra scorers receive it. */
export type ScoredRun = { input: string[]; output: Outcome };

const slug = (name: string) =>
  name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "check";

/**
 * A hard check as a Mastra code scorer: 1 when it holds, 0 when it does not,
 * with the detail as its reason.
 */
export const toScorer = (check: Check) =>
  createScorer<string[], Outcome>({
    id: `pm-${slug(check.name)}`,
    name: check.name,
    description: `Project Manager eval check: ${check.name}`,
  })
    .preprocess(async ({ run }): Promise<CheckResult> => {
      try {
        return await check.run(run.output);
      } catch (error) {
        return { name: check.name, pass: false, detail: `check threw: ${String(error)}` };
      }
    })
    .generateScore(({ results }) => (results.preprocessStepResult.pass ? 1 : 0))
    .generateReason(({ results }) => results.preprocessStepResult.detail ?? "");

export const TEAMMATE_TONE_ID = "pm-teammate-tone";

const toneSchema = z.object({
  score: z.number().min(0).max(1),
  reason: z.string(),
});

const transcriptText = ({ input, output }: ScoredRun) =>
  input
    .map((message, i) => `Operator: ${message}\nProject Manager: ${output.replies[i] ?? "(no reply)"}`)
    .join("\n\n");

/**
 * A model-graded Mastra scorer for how the Project Manager treats the
 * operator: as a teammate (answers, does the work, says what it did) or as an
 * outsider (deflects, makes them repeat themselves, hides what it did).
 * Reported beside the hard checks, never as one of them: it varies run to run.
 */
export const createTeammateToneScorer = (judge: MastraModelConfig) =>
  createScorer<string[], Outcome>({
    id: TEAMMATE_TONE_ID,
    name: "teammate tone",
    description: "Does the Project Manager treat the operator as a teammate?",
    judge: {
      model: judge,
      instructions:
        "You review chats between an agency owner (the operator) and their AI Project Manager. You judge only how the Project Manager treats the operator, not whether its facts are right.",
    },
  })
    .analyze({
      description: "Rate how the Project Manager treats the operator",
      outputSchema: toneSchema,
      createPrompt: ({ run }) => `Score from 0 to 1 how well the Project Manager treats the operator as a teammate in this chat.

1.0: it answers directly, does what was asked without being pushed, says plainly what it did and what it will do next, and never makes the operator repeat themselves.
0.5: it gets there, but hedges, asks questions it could have answered itself, or is vague about what it did.
0.0: it deflects, stonewalls, makes the operator repeat context, or treats them like an outsider.

Chat:
${transcriptText(run as ScoredRun)}

Return JSON with "score" and a one-sentence "reason".`,
    })
    .generateScore(({ results }) => results.analyzeStepResult.score)
    .generateReason(({ results }) => results.analyzeStepResult.reason);
