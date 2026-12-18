import {
  requireAgentChatModel,
  toAgentChatUnavailable,
} from "@/lib/agents/project-manager-chat-api";
import { resolveOperatorApiAccess } from "@/lib/auth/operator-api-access";
import type { AuthSession } from "@/lib/auth/session-context";
import type { EnvSource } from "@/lib/integrations/registry";
import { listEvalRuns, saveEvalRun, type EvalRun, type EvalScoreStore } from "./eval-run-store";
import { evalModelFor, type RunPmEvals } from "./run-pm-evals";

type ErrorBody = { error: string };
export type EvalApiResult<T> =
  | { status: 200; body: T }
  | { status: 401 | 403 | 502 | 503; body: ErrorBody };

/** How many past runs the evals page shows. */
export const EVAL_HISTORY_LIMIT = 20;

export const EVAL_RUN_FAILED_MESSAGE =
  "The eval run did not finish. Try again; if it keeps failing, check the server log.";

const operator = (session: AuthSession) => {
  const access = resolveOperatorApiAccess(session);
  if (access.status === "unauthenticated") {
    return { ok: false as const, result: { status: 401 as const, body: { error: "Unauthorized" } } };
  }
  if (access.status === "forbidden") {
    return { ok: false as const, result: { status: 403 as const, body: { error: "Forbidden" } } };
  }
  return { ok: true as const, context: access.context };
};

/** Runs work against Mastra's score storage. */
export type WithScoreStore = <T>(work: (store: EvalScoreStore) => Promise<T>) => Promise<T>;

export const handleListEvalRuns = async ({
  session,
  scores,
}: {
  session: AuthSession;
  scores: WithScoreStore;
}): Promise<EvalApiResult<{ runs: EvalRun[] }>> => {
  const access = operator(session);
  if (!access.ok) return access.result;
  const runs = await scores((store) => listEvalRuns(store, access.context.tenantId, EVAL_HISTORY_LIMIT));
  return { status: 200, body: { runs } };
};

/**
 * Runs every Project Manager scenario once in the eval sandbox on the chat's
 * own model, then saves its scores in Mastra's score storage for the operator's tenant.
 */
export const handleRunPmEvals = async ({
  session,
  env,
  scores,
  run,
}: {
  session: AuthSession;
  env: EnvSource;
  scores: WithScoreStore;
  run: RunPmEvals;
}): Promise<EvalApiResult<{ run: EvalRun }>> => {
  const access = operator(session);
  if (!access.ok) return access.result;

  try {
    requireAgentChatModel(env);
  } catch (error) {
    const unavailable = toAgentChatUnavailable(error);
    if (unavailable) return unavailable;
    throw error;
  }

  let report;
  try {
    report = await run({ model: evalModelFor(env) });
  } catch (error) {
    const kind = error instanceof Error && /^[A-Za-z_$][\w$]{0,59}$/.test(error.name) ? error.name : "unknown error";
    console.error(`[evals] project-manager eval run failed: ${kind}`);
    return { status: 502, body: { error: EVAL_RUN_FAILED_MESSAGE } };
  }

  const saved = await scores((store) =>
    saveEvalRun(store, { tenantId: access.context.tenantId, startedBy: access.context.userId, report }),
  );
  return { status: 200, body: { run: saved } };
};
