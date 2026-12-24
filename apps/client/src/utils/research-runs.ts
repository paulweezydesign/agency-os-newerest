export const RESEARCH_WORKFLOW_ID = "research";
export const DEFAULT_MAX_ATTEMPTS = 4;

export type ResearchRunKind = "waiting" | "editing" | "running" | "passed" | "stopped" | "failed";
export type ResearchRunFilter = "all" | "active" | "passed" | "stopped";

export type ResearchRunRecord = {
  runId: string;
  createdAt: string | Date;
  snapshot: unknown;
};

export type ResearchRunListItem = {
  runId: string;
  prompt: string;
  createdAt: string | Date;
  attempt: number;
  maxAttempts: number;
  kind: ResearchRunKind;
  currentStep?: string;
  score?: number;
  bestScore?: number;
};

type UnknownRecord = Record<string, unknown>;

const asRecord = (value: unknown): UnknownRecord =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as UnknownRecord)
    : {};

const parseSnapshot = (snapshot: unknown): UnknownRecord => {
  if (typeof snapshot !== "string") return asRecord(snapshot);

  try {
    return asRecord(JSON.parse(snapshot));
  } catch {
    return {};
  }
};

const readString = (record: UnknownRecord, key: string): string | undefined =>
  typeof record[key] === "string" ? (record[key] as string) : undefined;

const readNumber = (records: UnknownRecord[], keys: string[]): number | undefined => {
  for (const record of records) {
    for (const key of keys) {
      const value = record[key];
      if (typeof value === "number" && Number.isFinite(value)) return value;
    }
  }

  return undefined;
};

const firstStepId = (snapshot: UnknownRecord, key: string): string | undefined => {
  const paths = asRecord(snapshot[key]);
  return Object.keys(paths)[0];
};

const currentStepId = (snapshot: UnknownRecord): string | undefined =>
  firstStepId(snapshot, "activeStepsPath") ??
  firstStepId(snapshot, "waitingPaths") ??
  firstStepId(snapshot, "suspendedPaths") ??
  Object.keys(asRecord(snapshot.resumeLabels))[0];

export const researchStepLabel = (stepId: string | undefined): string | undefined => {
  if (!stepId) return undefined;

  const normalized = stepId.toLowerCase();
  if (normalized.includes("enhance") || normalized.includes("question")) return "Enhance";
  if (normalized.includes("brief")) return "Brief";
  if (normalized.includes("split")) return "Split";
  if (normalized.includes("research") || normalized.includes("section")) return "Research";
  if (normalized.includes("write") || normalized.includes("report")) return "Write";
  if (normalized.includes("grade") || normalized.includes("rubric")) return "Grade";
  return undefined;
};

const promptSnippet = (value: string | undefined): string => {
  const prompt = value?.replace(/\s+/g, " ").trim();
  if (!prompt) return "Research run";
  return prompt.length > 160 ? `${prompt.slice(0, 157).trimEnd()}…` : prompt;
};

export const normalizeResearchRun = (run: ResearchRunRecord): ResearchRunListItem => {
  const snapshot = parseSnapshot(run.snapshot);
  const context = asRecord(snapshot.context);
  const input = asRecord(context.input);
  const result = asRecord(snapshot.result);
  const resultOutput = asRecord(result.output);
  const grade = asRecord(context.grade);
  const gradeOutput = asRecord(grade.output);
  const domainRecords = [result, resultOutput, context, gradeOutput, grade];
  const status = readString(snapshot, "status")?.toLowerCase();
  const outcome = (readString(result, "outcome") ?? readString(result, "status") ?? readString(resultOutput, "outcome") ?? readString(resultOutput, "status"))?.toLowerCase();
  const maxAttempts = Math.max(
    1,
    Math.floor(readNumber(domainRecords, ["maxAttempts", "attemptLimit"]) ?? DEFAULT_MAX_ATTEMPTS),
  );
  const attempt = Math.min(
    maxAttempts,
    Math.max(1, Math.floor(readNumber(domainRecords, ["attempt", "attemptCount", "currentAttempt"]) ?? 1)),
  );
  const score = readNumber([result, resultOutput, gradeOutput, grade], ["score", "rubricScore"]);
  const bestScore = readNumber([result, resultOutput], ["bestScore", "bestRubricScore"]) ?? score;
  const stepId = currentStepId(snapshot);
  const currentStep = researchStepLabel(stepId);

  let kind: ResearchRunKind = "running";
  if (["failed", "canceled", "bailed", "tripwire", "skipped"].includes(status ?? "")) {
    kind = "failed";
  } else if (status === "suspended") {
    kind = currentStep === "Brief" ? "editing" : "waiting";
  } else if (status === "success") {
    kind = outcome === "stopped" || (result.passed === false && attempt >= maxAttempts) ? "stopped" : "passed";
  }

  return {
    runId: run.runId,
    prompt: promptSnippet(readString(input, "prompt") ?? readString(result, "prompt")),
    createdAt: run.createdAt,
    attempt,
    maxAttempts,
    kind,
    currentStep: kind === "running" ? currentStep : undefined,
    score,
    bestScore,
  };
};

export const normalizeResearchRuns = (runs: ResearchRunRecord[]): ResearchRunListItem[] =>
  runs
    .map(normalizeResearchRun)
    .sort((left, right) => {
      if (left.kind === "waiting" && right.kind !== "waiting") return -1;
      if (right.kind === "waiting" && left.kind !== "waiting") return 1;
      return new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime();
    });

export const filterResearchRuns = (
  runs: ResearchRunListItem[],
  filter: ResearchRunFilter,
): ResearchRunListItem[] => {
  if (filter === "all") return runs;
  if (filter === "active") return runs.filter((run) => ["waiting", "editing", "running"].includes(run.kind));
  return runs.filter((run) => run.kind === filter);
};
