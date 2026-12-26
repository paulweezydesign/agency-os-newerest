/**
 * The single data source for every screen.
 *
 * The agent server from the Rag Starter plan does not exist in this repository yet,
 * so this module serves the plan's domain model from an in-memory store with realistic
 * records. Screens never import the sample data directly: they call these functions,
 * which is where the `mastraClient` calls will go when the server lands. Saves,
 * versions and rollbacks behave the way the plan specifies, so the UI can be built and
 * exercised end to end today.
 */
import {
  collections as seedCollections,
  datasets as seedDatasets,
  documents as seedDocuments,
  experiments as seedExperiments,
  modelOptions,
  pages as seedPages,
  prompts as seedPrompts,
  proposals as seedProposals,
  runs as seedRuns,
  settings as seedSettings,
  skills as seedSkills,
  threads as seedThreads,
  workflows as seedWorkflows,
} from "@/data/sample-data";
import { advanceRun } from "@/lib/research";
import { appendVersion, rollbackVersion } from "@/lib/versions";
import type {
  ChatMessage,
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

const LATENCY_MS = 120;
const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const wait = () => new Promise<void>((resolve) => setTimeout(resolve, LATENCY_MS));
const uid = () => Math.random().toString(36).slice(2, 10);

const db = {
  threads: clone(seedThreads),
  runs: clone(seedRuns),
  documents: clone(seedDocuments),
  pages: clone(seedPages),
  proposals: clone(seedProposals),
  prompts: clone(seedPrompts),
  skills: clone(seedSkills),
  workflows: clone(seedWorkflows),
  datasets: clone(seedDatasets),
  experiments: clone(seedExperiments),
  settings: clone(seedSettings),
};

export const collectionOptions = [...seedCollections];
export const availableModels = [...modelOptions];

export const getDashboard = async () => {
  await wait();
  return clone({
    threads: db.threads,
    runs: db.runs,
    documents: db.documents.filter((d) => d.status === "Active"),
    proposalCount: db.proposals.length,
    waitingRuns: db.runs.filter((r) => r.status === "waiting"),
    spend: db.settings.spend,
    monthlyBudget: db.settings.monthlyBudget,
    alertThreshold: db.settings.alertThreshold,
  });
};

// Chat

export const listThreads = async (): Promise<Thread[]> => {
  await wait();
  return clone(db.threads);
};

export const getThread = async (threadId: string): Promise<Thread | null> => {
  await wait();
  return clone(db.threads.find((t) => t.id === threadId) ?? null);
};

export const createThread = async (): Promise<Thread> => {
  await wait();
  const thread: Thread = { id: uid(), title: "New chat", updatedAt: new Date().toISOString().slice(0, 10), messages: [] };
  db.threads.unshift(thread);
  return clone(thread);
};

/** Queues the user's message and returns the reply the chat agent will stream. */
export const prepareReply = async (threadId: string, text: string): Promise<ChatMessage> => {
  const thread = db.threads.find((t) => t.id === threadId);
  if (!thread) throw new Error("Thread not found");
  const message: ChatMessage = {
    id: uid(),
    role: "user",
    text,
    citations: [],
    scores: [],
    feedback: null,
  };
  thread.messages.push(message);
  if (thread.title === "New chat") thread.title = text.slice(0, 48);
  await wait();
  return {
    id: uid(),
    role: "assistant",
    text: "Onboarding starts with a kickoff brief and a signed statement of work. The brief captures goals, audience and constraints, and design work starts once the deposit is recorded. Every project then passes design review before development.",
    citations: [
      { index: 1, title: "Client onboarding runbook", docId: "runbook", page: 2, chunk: "Kickoff brief first, then the SOW. No design work starts before the deposit is recorded." },
      { index: 2, title: "Design review checklist", docId: "checklist", page: 1, chunk: "Every project passes design review before development." },
    ],
    scores: [
      { label: "Faithfulness", value: 0.95 },
      { label: "Context relevance", value: 0.92 },
      { label: "Answer relevancy", value: 0.94 },
    ],
    feedback: null,
  };
};

export const commitReply = async (threadId: string, reply: ChatMessage): Promise<void> => {
  const thread = db.threads.find((t) => t.id === threadId);
  if (thread) thread.messages.push(clone(reply));
};

export const setFeedback = async (threadId: string, messageId: string, value: "up" | "down"): Promise<void> => {
  const thread = db.threads.find((t) => t.id === threadId);
  const message = thread?.messages.find((m) => m.id === messageId);
  if (message) message.feedback = value;
  if (value === "down" && thread && message) {
    const index = thread.messages.findIndex((m) => m.id === messageId);
    const question = thread.messages.slice(0, index).reverse().find((m) => m.role === "user");
    const dataset = db.datasets.find((d) => d.kind === "Chat feedback");
    dataset?.items.push([question?.text ?? "", message.text, new Date().toISOString().slice(0, 10)]);
  }
};

// Research

export const listRuns = async (): Promise<ResearchRun[]> => {
  await wait();
  return clone(db.runs);
};

export const getRun = async (runId: string): Promise<ResearchRun | null> => {
  const index = db.runs.findIndex((r) => r.id === runId);
  if (index < 0) return null;
  db.runs[index] = advanceRun(db.runs[index]);
  await wait();
  return clone(db.runs[index]);
};

export const createRun = async (prompt: string): Promise<ResearchRun> => {
  await wait();
  const run: ResearchRun = {
    ...clone(seedRuns[0]),
    id: uid(),
    prompt,
    startedAt: new Date().toISOString().slice(0, 10),
    status: "waiting",
    tokensUsed: 0,
    dollarsUsed: 0,
  };
  db.runs.unshift(run);
  return clone(run);
};

export const submitAnswers = async (runId: string, answers: Record<string, string>): Promise<void> => {
  const run = db.runs.find((r) => r.id === runId);
  if (!run) throw new Error("Run not found");
  await wait();
  run.answers = answers;
  run.enhancedBrief = `${run.prompt}. ${Object.values(answers).filter(Boolean).join(". ")}`;
  run.status = "brief";
  run.step = 1;
};

export const continueBrief = async (runId: string, brief: string): Promise<void> => {
  const run = db.runs.find((r) => r.id === runId);
  if (!run) throw new Error("Run not found");
  await wait();
  run.enhancedBrief = brief;
  run.status = "running";
  run.step = 3;
  run.sections = [
    { id: uid(), goal: "Kickoff and scope", expectedOutput: "Summary with sources", status: "Researching", findings: "", sources: [] },
    { id: uid(), goal: "Process and assets", expectedOutput: "Checklist", status: "Queued", findings: "", sources: [] },
    { id: uid(), goal: "Risks and open questions", expectedOutput: "Risk list", status: "Queued", findings: "", sources: [] },
  ];
};

export const restartRun = async (runId: string): Promise<void> => {
  const run = db.runs.find((r) => r.id === runId);
  if (!run) throw new Error("Run not found");
  await wait();
  run.status = "brief";
  run.step = 1;
  run.attempt = 1;
};

// Versioned records: documents, Knowledge pages, prompts, skills, workflow configs, datasets

const stores = {
  document: () => db.documents,
  knowledge: () => db.pages,
  prompt: () => db.prompts,
  skill: () => db.skills,
  workflow: () => db.workflows,
  dataset: () => db.datasets,
} as const;

export type VersionedKind = keyof typeof stores;

type StoredRecord = { id: string; versions: import("@/types").DocVersion[]; title?: string; name?: string };

export const getVersionedItem = (kind: VersionedKind, id: string): VersionedItem | null => {
  const record = (stores[kind]() as unknown as StoredRecord[]).find((r) => r.id === id);
  return record ? clone({ ...record, kind, title: record.title ?? record.name ?? record.id }) : null;
};

export const listVersions = async (kind: VersionedKind, id: string): Promise<VersionedItem | null> => {
  await wait();
  return getVersionedItem(kind, id);
};

export const rollback = async (kind: VersionedKind, id: string, versionId: string): Promise<void> => {
  const records = stores[kind]() as unknown as VersionedItem[];
  const index = records.findIndex((r) => r.id === id);
  if (index < 0) throw new Error("Record not found");
  await wait();
  const restored = rollbackVersion(records[index], versionId);
  if (kind === "dataset") {
    Object.assign(restored, { items: JSON.parse(restored.versions[0].content) });
  } else if (kind === "workflow") {
    Object.assign(restored, JSON.parse(restored.versions[0].content));
  }
  records[index] = restored;
};

// Library

const advanceIngestion = (doc: LibraryDocument) => {
  if (doc.ingestionStep < 5 && !doc.ingestionFailed) {
    doc.ingestionStep += 1;
    if (doc.ingestionStep === 5 && !doc.summary) doc.summary = `Summary generated for ${doc.title}.`;
  }
};

export const listDocuments = async (): Promise<LibraryDocument[]> => {
  db.documents.forEach(advanceIngestion);
  await wait();
  return clone(db.documents);
};

export const getDocument = async (docId: string): Promise<LibraryDocument | null> => {
  const doc = db.documents.find((d) => d.id === docId);
  if (doc) advanceIngestion(doc);
  await wait();
  return clone(doc ?? null);
};

type DocumentFile = { name: string; type: string; uri?: string; mimeType?: string };

const versionFile = (file: DocumentFile) => ({ fileName: file.name, fileUri: file.uri, mimeType: file.mimeType });

export const uploadDocuments = async (files: DocumentFile[]): Promise<void> => {
  await wait();
  files.forEach((file) => {
    db.documents.unshift({
      id: uid(),
      title: file.name,
      type: file.type,
      tags: [],
      suggestedTags: [],
      collection: "Briefs",
      client: "Internal",
      project: "",
      summary: "",
      status: "Active",
      updatedAt: new Date().toISOString().slice(0, 10),
      ingestionStep: 1,
      ingestionFailed: file.type === "unknown",
      versions: appendVersion([], "", "First version", "pwdesignhtx", undefined, versionFile(file)),
      snippet: "",
    });
  });
};

/** Adds an uploaded file as a new head version, retaining every earlier version. */
export const uploadDocumentVersion = async (docId: string, file: DocumentFile): Promise<LibraryDocument> => {
  const doc = db.documents.find((d) => d.id === docId);
  if (!doc) throw new Error("Document not found");
  if (file.type === "unknown") throw new Error("Choose a PDF, DOCX, Markdown, HTML, text or image file.");
  await wait();
  doc.type = file.type;
  doc.updatedAt = new Date().toISOString().slice(0, 10);
  doc.versions = appendVersion(doc.versions, "", "Uploaded new version", "pwdesignhtx", undefined, versionFile(file));
  doc.summary = "";
  doc.suggestedTags = [];
  doc.ingestionStep = 1;
  doc.ingestionFailed = false;
  return clone(doc);
};

export const saveDocument = async (
  docId: string,
  fields: Pick<LibraryDocument, "title" | "tags" | "collection" | "client" | "project">,
  changeNote: string,
): Promise<void> => {
  const doc = db.documents.find((d) => d.id === docId);
  if (!doc) throw new Error("Document not found");
  await wait();
  const latest = doc.versions[0];
  Object.assign(doc, fields);
  doc.updatedAt = new Date().toISOString().slice(0, 10);
  doc.versions = appendVersion(
    doc.versions,
    latest?.content ?? doc.summary,
    changeNote,
    "pwdesignhtx",
    undefined,
    { fileName: latest?.fileName, fileUri: latest?.fileUri, mimeType: latest?.mimeType },
  );
};

export type DocumentDownload = { content: string; fileName: string; mimeType: string; fileUri?: string };

/** The agent server will replace this lookup with a short-lived signed URL. */
export const getDocumentDownload = async (docId: string): Promise<DocumentDownload> => {
  const doc = db.documents.find((d) => d.id === docId);
  if (!doc) throw new Error("Document not found");
  await wait();
  const latest = doc.versions[0];
  const extensions: Record<string, string> = { pdf: "pdf", docx: "docx", markdown: "md", html: "html", text: "txt", image: "png" };
  const mimeTypes: Record<string, string> = { pdf: "application/pdf", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", markdown: "text/markdown", html: "text/html", text: "text/plain", image: "image/png" };
  const extension = extensions[doc.type] ?? "txt";
  const fileName = latest?.fileName ?? (doc.title.toLowerCase().endsWith(`.${extension}`) ? doc.title : `${doc.title}.${extension}`);
  return {
    content: latest?.content || doc.summary || doc.title,
    fileName,
    mimeType: latest?.mimeType ?? mimeTypes[doc.type] ?? "text/plain",
    fileUri: latest?.fileUri,
  };
};

export const setDocumentStatus = async (docId: string, status: "Active" | "Archived"): Promise<void> => {
  const doc = db.documents.find((d) => d.id === docId);
  if (doc) doc.status = status;
};

export const resolveSuggestedTag = async (docId: string, tag: string, accept: boolean): Promise<void> => {
  const doc = db.documents.find((d) => d.id === docId);
  if (!doc) return;
  doc.suggestedTags = doc.suggestedTags.filter((t) => t !== tag);
  if (accept && !doc.tags.includes(tag)) doc.tags.push(tag);
};

/** The Knowledge Curator's draft from a document waits in the approval queue. */
export const draftKnowledgePage = async (docId: string): Promise<void> => {
  const doc = db.documents.find((d) => d.id === docId);
  if (!doc) throw new Error("Document not found");
  await wait();
  db.proposals.unshift({
    id: uid(),
    pageId: "new",
    pageTitle: `New page: ${doc.title}`,
    agent: "Knowledge Curator",
    source: `Document: ${doc.title}`,
    createdAt: new Date().toISOString().slice(0, 10),
    current: "",
    proposed: doc.summary || doc.versions[0]?.content || doc.title,
  });
};

export const retryIngestion = async (docId: string): Promise<void> => {
  const doc = db.documents.find((d) => d.id === docId);
  if (doc) {
    doc.ingestionFailed = false;
    doc.ingestionStep = Math.max(1, doc.ingestionStep);
  }
};

// Knowledge

export const listPages = async (): Promise<KnowledgePage[]> => {
  await wait();
  return clone(db.pages);
};

export const savePage = async (pageId: string, title: string, text: string, changeNote: string): Promise<void> => {
  const page = db.pages.find((p) => p.id === pageId);
  if (!page) throw new Error("Page not found");
  await wait();
  page.title = title;
  page.updatedAt = new Date().toISOString().slice(0, 10);
  page.versions = appendVersion(page.versions, text, changeNote);
};

export const createPage = async (title: string): Promise<KnowledgePage> => {
  await wait();
  const page: KnowledgePage = {
    id: uid(),
    title,
    category: "Process",
    status: "Active",
    updatedAt: new Date().toISOString().slice(0, 10),
    versions: appendVersion([], "", "First version"),
  };
  db.pages.unshift(page);
  return clone(page);
};

export const setPageStatus = async (pageId: string, status: "Active" | "Archived"): Promise<void> => {
  const page = db.pages.find((p) => p.id === pageId);
  if (page) page.status = status;
};

export const listProposals = async () => {
  await wait();
  return clone(db.proposals);
};

export const approveProposal = async (proposalId: string): Promise<void> => {
  const index = db.proposals.findIndex((p) => p.id === proposalId);
  if (index < 0) return;
  const proposal = db.proposals[index];
  await wait();
  if (proposal.pageId === "new") {
    db.pages.unshift({
      id: uid(),
      title: proposal.pageTitle.replace("New page: ", ""),
      category: "Process",
      status: "Active",
      updatedAt: new Date().toISOString().slice(0, 10),
      versions: appendVersion([], proposal.proposed, "Approved proposal"),
    });
  } else {
    const page = db.pages.find((p) => p.id === proposal.pageId);
    if (page) page.versions = appendVersion(page.versions, proposal.proposed, `Approved: ${proposal.agent}`, proposal.agent);
  }
  db.proposals.splice(index, 1);
};

export const rejectProposal = async (proposalId: string): Promise<void> => {
  const index = db.proposals.findIndex((p) => p.id === proposalId);
  if (index >= 0) db.proposals.splice(index, 1);
};

// Prompts, skills, workflows

export const listPrompts = async (): Promise<Prompt[]> => {
  await wait();
  return clone(db.prompts);
};

export const savePrompt = async (promptId: string, text: string, changeNote: string): Promise<void> => {
  const prompt = db.prompts.find((p) => p.id === promptId);
  if (!prompt) throw new Error("Prompt not found");
  await wait();
  prompt.versions = appendVersion(prompt.versions, text, changeNote);
};

export const listSkills = async (): Promise<Skill[]> => {
  await wait();
  return clone(db.skills);
};

export const saveSkill = async (
  skillId: string,
  fields: Pick<Skill, "name" | "description" | "loadMode" | "agents">,
  text: string,
  changeNote: string,
): Promise<void> => {
  const skill = db.skills.find((s) => s.id === skillId);
  if (!skill) throw new Error("Skill not found");
  await wait();
  Object.assign(skill, fields);
  skill.versions = appendVersion(skill.versions, text, changeNote);
};

export const createSkill = async (name: string): Promise<Skill> => {
  await wait();
  const skill: Skill = {
    id: uid(),
    name,
    description: "",
    loadMode: "On demand",
    agents: [],
    status: "Active",
    versions: appendVersion([], "# New skill\n", "First version"),
  };
  db.skills.unshift(skill);
  return clone(skill);
};

export const setSkillStatus = async (skillId: string, status: "Active" | "Archived"): Promise<void> => {
  const skill = db.skills.find((s) => s.id === skillId);
  if (skill) skill.status = status;
};

export const listWorkflows = async (): Promise<WorkflowConfig[]> => {
  await wait();
  return clone(db.workflows);
};

export const saveWorkflow = async (config: WorkflowConfig, changeNote: string): Promise<void> => {
  const index = db.workflows.findIndex((w) => w.id === config.id);
  if (index < 0) throw new Error("Workflow not found");
  await wait();
  db.workflows[index] = {
    ...clone(config),
    versions: appendVersion(config.versions, JSON.stringify({ ...config, versions: undefined }, null, 2), changeNote),
  };
};

// Evals

export const listDatasets = async (): Promise<Dataset[]> => {
  await wait();
  return clone(db.datasets);
};

export const addDatasetItem = async (datasetId: string, item: string[], changeNote: string): Promise<void> => {
  const dataset = db.datasets.find((d) => d.id === datasetId);
  if (!dataset) throw new Error("Dataset not found");
  await wait();
  dataset.items.push(item);
  dataset.versions = appendVersion(dataset.versions, JSON.stringify(dataset.items), changeNote);
};

export const createDataset = async (name: string, kind: Dataset["kind"]): Promise<Dataset> => {
  await wait();
  const dataset: Dataset = {
    id: uid(),
    name,
    kind,
    columns: kind === "RAG" ? ["Question", "Expected answer", "Source documents"] : ["Input", "Expected output"],
    items: [],
    versions: appendVersion([], "[]", "First version"),
  };
  db.datasets.unshift(dataset);
  return clone(dataset);
};

export const listExperiments = async (): Promise<Experiment[]> => {
  await wait();
  return clone(db.experiments);
};

export const getExperiment = async (experimentId: string): Promise<Experiment | null> => {
  await wait();
  return clone(db.experiments.find((e) => e.id === experimentId) ?? null);
};

export const compareExperiments = async (ids: string[]): Promise<Experiment[]> => {
  await wait();
  return clone(db.experiments.filter((e) => ids.includes(e.id)));
};

export const createExperiment = async (
  datasetId: string,
  target: string,
  model: string,
): Promise<Experiment> => {
  const dataset = db.datasets.find((d) => d.id === datasetId);
  if (!dataset) throw new Error("Dataset not found");
  await wait();
  const experiment: Experiment = {
    id: uid(),
    datasetId,
    datasetName: dataset.name,
    datasetVersion: dataset.versions[0].number,
    target,
    model,
    startedAt: new Date().toISOString().slice(0, 10),
    status: "Running",
    done: 0,
    total: dataset.items.length,
    pins: [{ label: "Answer prompt", value: "v2" }, { label: "Agent server commit", value: "a1c9f42" }],
    scores: [],
    baselineScore: 0.9,
    items: [],
  };
  db.experiments.unshift(experiment);
  return clone(experiment);
};

// Settings

export const getSettings = async (): Promise<Settings> => {
  await wait();
  return clone(db.settings);
};

export const saveObservation = async (observationId: string, text: string): Promise<void> => {
  const observation = db.settings.observations.find((o) => o.id === observationId);
  if (observation) observation.text = text;
};

export const deleteObservation = async (observationId: string): Promise<void> => {
  db.settings.observations = db.settings.observations.filter((o) => o.id !== observationId);
};

export const saveModel = async (agent: string, model: string): Promise<void> => {
  const entry = db.settings.models.find((m) => m.agent === agent);
  if (entry) entry.model = model;
};

export const saveBudget = async (monthlyBudget: number, alertThreshold: number): Promise<void> => {
  db.settings.monthlyBudget = monthlyBudget;
  db.settings.alertThreshold = alertThreshold;
};
