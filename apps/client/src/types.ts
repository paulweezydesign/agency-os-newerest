export type Platform = "android" | "web";
export type LoadState = "loading" | "ready" | "error";

export type ChatRole = "user" | "assistant";

export type Citation = {
  index: number;
  title: string;
  docId: string;
  page: number;
  chunk: string;
};

export type Score = { label: string; value: number; passMark?: number };

export type ChatMessage = {
  id: string;
  role: ChatRole;
  text: string;
  citations: Citation[];
  scores: Score[];
  feedback: "up" | "down" | null;
  failed?: boolean;
};

export type Thread = { id: string; title: string; updatedAt: string; messages: ChatMessage[] };

export type RunStatus = "waiting" | "brief" | "running" | "passed" | "stopped" | "failed";
export type StepStatus = "pending" | "current" | "done";
export type SectionStatus = "Queued" | "Researching" | "Done" | "Redo";

export type ResearchSection = {
  id: string;
  goal: string;
  expectedOutput: string;
  status: SectionStatus;
  findings: string;
  sources: string[];
};

export type Attempt = { number: number; score: number; reasons: string[]; redoneSections: string[] };

export type RunPin = { label: string; value: string };

export type ResearchRun = {
  id: string;
  prompt: string;
  startedAt: string;
  status: RunStatus;
  step: number;
  attempt: number;
  enhancedBrief: string;
  questions: string[];
  answers: Record<string, string>;
  sections: ResearchSection[];
  attempts: Attempt[];
  report: string;
  savedVersion: number | null;
  tokensUsed: number;
  dollarsUsed: number;
  tokenCeiling: number;
  dollarCeiling: number;
  pins: RunPin[];
};

export type IngestionStep = "Stored" | "Text extracted" | "Chunked" | "Embedded" | "Summary generated";

export type DocVersion = {
  id: string;
  number: number;
  effectiveDate: string;
  author: string;
  changeNote: string;
  diffSummary: string;
  content: string;
  fileName?: string;
  fileUri?: string;
  mimeType?: string;
};

export type LibraryDocument = {
  id: string;
  title: string;
  type: string;
  tags: string[];
  suggestedTags: string[];
  collection: string;
  client: string;
  project: string;
  summary: string;
  status: "Active" | "Archived";
  updatedAt: string;
  ingestionStep: number;
  ingestionFailed: boolean;
  versions: DocVersion[];
  snippet: string;
};

export type KnowledgePage = {
  id: string;
  title: string;
  category: string;
  status: "Active" | "Archived";
  updatedAt: string;
  versions: DocVersion[];
};

export type Proposal = {
  id: string;
  pageId: string;
  pageTitle: string;
  agent: string;
  source: string;
  createdAt: string;
  current: string;
  proposed: string;
};

export type Prompt = {
  id: string;
  agent: string;
  step: string;
  name: string;
  versions: DocVersion[];
};

export type Skill = {
  id: string;
  name: string;
  description: string;
  loadMode: "Startup" | "On demand";
  agents: string[];
  status: "Active" | "Archived";
  versions: DocVersion[];
};

export type RubricCriterion = { id: string; name: string; description: string; weight: number };

export type WorkflowConfig = {
  id: string;
  name: string;
  stepPrompts: { step: string; prompt: string; version: number }[];
  criteria: RubricCriterion[];
  passMark: number;
  attemptLimit: number;
  minSections: number;
  maxSections: number;
  models: { agent: string; model: string }[];
  tokenCeiling: number;
  dollarCeiling: number;
  versions: DocVersion[];
};

export type DatasetKind = "RAG" | "Research" | "Grader" | "Chat feedback";

export type Dataset = {
  id: string;
  name: string;
  kind: DatasetKind;
  columns: string[];
  items: string[][];
  versions: DocVersion[];
};

export type Experiment = {
  id: string;
  datasetId: string;
  datasetName: string;
  datasetVersion: number;
  target: string;
  model: string;
  startedAt: string;
  status: "Running" | "Complete" | "Failed";
  done: number;
  total: number;
  pins: RunPin[];
  scores: Score[];
  baselineScore: number;
  items: { input: string; output: string; scores: Score[]; reasons: string[] }[];
};

export type Observation = { id: string; text: string; date: string; threadId: string };

export type Settings = {
  observations: Observation[];
  models: { agent: string; model: string }[];
  monthlyBudget: number;
  alertThreshold: number;
  spend: number;
  user: string;
  agentUrl: string;
  agentHealthy: boolean;
};

export type VersionedItem = {
  id: string;
  title: string;
  name?: string;
  kind: "document" | "knowledge" | "prompt" | "skill" | "workflow" | "dataset";
  versions: DocVersion[];
};
