import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { toAuthSession } from "@/lib/auth/to-auth-session";
import { withEvalScoreStore } from "@/lib/evals/get-eval-score-store";
import { handleListEvalRuns, handleRunPmEvals } from "@/lib/evals/pm-evals-api";
import { runPmEvalsInSandbox } from "@/lib/evals/run-pm-evals";

// A run is about 13 short chats on the chat model, run six at a time.
export const maxDuration = 300;
export const dynamic = "force-dynamic";

export const GET = async () => {
  const result = await handleListEvalRuns({
    session: toAuthSession(await auth()),
    scores: withEvalScoreStore,
  });
  return NextResponse.json(result.body, { status: result.status });
};

export const POST = async () => {
  const result = await handleRunPmEvals({
    session: toAuthSession(await auth()),
    env: process.env,
    scores: withEvalScoreStore,
    run: runPmEvalsInSandbox,
  });
  return NextResponse.json(result.body, { status: result.status });
};
