/**
 * The client's data layer. Every call goes to the Mastra agent server at
 * EXPO_PUBLIC_AGENT_URL (localhost:4111 in development), which serves the
 * domain routes at its root and the agents under /api. Screens never construct
 * URLs themselves: they call these functions.
 */
import type {
  Dataset,
  Experiment,
  KnowledgePage,
  LibraryDocument,
  Prompt,
  ResearchRun,
  Settings,
  Skill,
  Thread,
  VersionedItem,
  WorkflowConfig,
} from "@/types";
import type { PickedFile } from "@/utils/file-type";

export type VersionedKind = "document" | "knowledge" | "prompt" | "skill" | "workflow" | "dataset";
export type DocumentDownload = { content: string; fileName: string; mimeType: string; fileUri?: string };
export type DocumentFile = { name: string; type: string; uri?: string; mimeType?: string };

const AGENT_URL = (process.env.EXPO_PUBLIC_AGENT_URL ?? "http://localhost:4111").replace(/\/+$/, "");
export const agentUrl = AGENT_URL;

const message = async (response: Response) => {
  const text = await response.text().catch(() => "");
  return text || `The agent server answered ${response.status}`;
};

const checkOk = async (response: Response) => {
  if (!response.ok) throw new Error(await message(response));
};

const request = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
  const response = await fetch(`${AGENT_URL}${path}`, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  await checkOk(response);
  return (await response.json()) as T;
};

const get = <T>(path: string) => request<T>("GET", path);
const postOk = async (path: string, body?: unknown) => {
  await request<unknown>("POST", path, body);
};
const post = <T>(path: string, body?: unknown) => request<T>("POST", path, body);
const getOrNull = async <T>(path: string): Promise<T | null> => {
  const response = await fetch(`${AGENT_URL}${path}`);
  if (response.status === 404) return null;
  await checkOk(response);
  return (await response.json()) as T;
};

/** Uploads one picked file, from the browser File on web or its uri on Android. */
const fileOf = async (file: PickedFile | DocumentFile): Promise<Blob> =>
  "file" in file && file.file ? file.file : await (await fetch(file.uri ?? "")).blob();

// Dashboard

export type Dashboard = {
  threads: Thread[];
  runs: ResearchRun[];
  documents: LibraryDocument[];
  proposalCount: number;
  waitingRuns: ResearchRun[];
  spend: number;
  monthlyBudget: number;
  alertThreshold: number;
};

export const getDashboard = () => get<Dashboard>("/dashboard");

// Chat

export const listThreads = () => get<Thread[]>("/threads");
export const getThread = (threadId: string) => getOrNull<Thread>(`/threads/${threadId}`);
export const createThread = () => post<Thread>("/threads");
export const commitExchange = (threadId: string, userText: string, assistantText: string) =>
  post<Thread>(`/threads/${threadId}/exchange`, { userText, assistantText });
export const commitFailedMessage = (threadId: string, userText: string) =>
  postOk(`/threads/${threadId}/failed`, { userText });
export const setFeedback = (threadId: string, messageId: string, value: "up" | "down") =>
  postOk(`/threads/${threadId}/feedback`, { messageId, value });

// Research

export const listRuns = () => get<ResearchRun[]>("/runs");
export const getRun = (runId: string) => getOrNull<ResearchRun>(`/runs/${runId}`);
export const createRun = (prompt: string) => post<ResearchRun>("/runs", { prompt });
export const submitAnswers = (runId: string, answers: Record<string, string>) =>
  postOk(`/runs/${runId}/answers`, { answers });
export const continueBrief = (runId: string, brief: string) => postOk(`/runs/${runId}/brief`, { brief });
export const restartRun = (runId: string) => postOk(`/runs/${runId}/restart`);

// Version history

export const listVersions = (kind: VersionedKind, id: string) => getOrNull<VersionedItem>(`/versions/${kind}/${id}`);
export const rollback = (kind: VersionedKind, id: string, versionId: string) =>
  postOk(`/versions/${kind}/${id}/rollback`, { versionId });

// Library

export const listDocuments = () => get<LibraryDocument[]>("/documents");
export const getDocument = (docId: string) => getOrNull<LibraryDocument>(`/documents/${docId}`);
export const uploadDocuments = async (files: PickedFile[]) => {
  if (!files.length) return;
  const form = new FormData();
  for (const file of files) form.append("files", await fileOf(file), file.name);
  await checkOk(await fetch(`${AGENT_URL}/documents/upload`, { method: "POST", body: form }));
};
export const uploadDocumentVersion = async (docId: string, file: DocumentFile) => {
  const form = new FormData();
  form.append("file", await fileOf(file), file.name);
  await checkOk(await fetch(`${AGENT_URL}/documents/${docId}/version`, { method: "POST", body: form }));
  return getDocument(docId);
};
export const saveDocument = (
  docId: string,
  fields: Pick<LibraryDocument, "title" | "tags" | "collection" | "client" | "project">,
  changeNote: string,
) => postOk(`/documents/${docId}/save`, { fields, changeNote });
export const setDocumentStatus = (docId: string, status: "Active" | "Archived") =>
  postOk(`/documents/${docId}/status`, { status });
export const resolveSuggestedTag = (docId: string, tag: string, accept: boolean) =>
  postOk(`/documents/${docId}/tag`, { tag, accept });
export const retryIngestion = (docId: string) => postOk(`/documents/${docId}/retry-ingestion`);
export const draftKnowledgePage = (docId: string) => postOk(`/documents/${docId}/draft-knowledge`);
export const getDocumentDownload = async (docId: string): Promise<DocumentDownload> => {
  const download = await get<DocumentDownload>(`/documents/${docId}/download`);
  return { ...download, fileUri: download.fileUri ? `${AGENT_URL}${download.fileUri}` : undefined };
};

// Knowledge

export const listPages = () => get<KnowledgePage[]>("/pages");
export const createPage = (title: string) => post<KnowledgePage>("/pages", { title });
export const savePage = (pageId: string, title: string, text: string, changeNote: string) =>
  postOk(`/pages/${pageId}/save`, { title, text, changeNote });
export const setPageStatus = (pageId: string, status: "Active" | "Archived") =>
  postOk(`/pages/${pageId}/status`, { status });
export const listProposals = () => get<import("@/types").Proposal[]>("/proposals");
export const approveProposal = (proposalId: string) => postOk(`/proposals/${proposalId}/approve`);
export const rejectProposal = (proposalId: string) => postOk(`/proposals/${proposalId}/reject`);

// Prompts, skills, workflows

export const listPrompts = () => get<Prompt[]>("/prompts");
export const savePrompt = (promptId: string, text: string, changeNote: string) =>
  postOk(`/prompts/${promptId}/save`, { text, changeNote });
export const listSkills = () => get<Skill[]>("/skills");
export const createSkill = (name: string) => post<Skill>("/skills", { name });
export const saveSkill = (
  skillId: string,
  fields: Pick<Skill, "name" | "description" | "loadMode" | "agents">,
  text: string,
  changeNote: string,
) => postOk(`/skills/${skillId}/save`, { fields, text, changeNote });
export const setSkillStatus = (skillId: string, status: "Active" | "Archived") =>
  postOk(`/skills/${skillId}/status`, { status });
export const listWorkflows = () => get<WorkflowConfig[]>("/workflows");
export const saveWorkflow = (config: WorkflowConfig, changeNote: string) =>
  postOk(`/workflows/${config.id}/save`, { config, changeNote });

// Evals

export const listDatasets = () => get<Dataset[]>("/datasets");
export const createDataset = (name: string, kind: Dataset["kind"]) => post<Dataset>("/datasets", { name, kind });
export const addDatasetItem = (datasetId: string, item: string[], changeNote: string) =>
  postOk(`/datasets/${datasetId}/items`, { item, changeNote });
export const listExperiments = () => get<Experiment[]>("/experiments");
export const getExperiment = (experimentId: string) => getOrNull<Experiment>(`/experiments/${experimentId}`);
export const compareExperiments = (ids: string[]) => post<Experiment[]>("/experiments/compare", { ids });
export const createExperiment = (datasetId: string, target: string, model: string) =>
  post<Experiment>("/experiments", { datasetId, target, model });

// Settings

export const getSettings = () => get<Settings>("/settings");
export const saveObservation = (observationId: string, text: string) =>
  postOk("/settings/observation", { id: observationId, text });
export const deleteObservation = (observationId: string) => postOk(`/settings/observation/${observationId}/delete`);
export const saveModel = (agent: string, model: string) => postOk("/settings/model", { agent, model });
export const saveBudget = (monthlyBudget: number, alertThreshold: number) =>
  postOk("/settings/budget", { monthlyBudget, alertThreshold });

// Option lists the pickers show; the agent's seed data defines them.

export const collectionOptions = ["Runbooks", "Standards", "Briefs", "Templates"];
export const availableModels = ["gpt-5.2", "gpt-5.2-mini", "claude-sonnet-4.5", "claude-haiku-4.5"];
