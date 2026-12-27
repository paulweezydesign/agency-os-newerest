import { mkdir, readFile as readFileBytes, writeFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import os from "node:os";

import mongoose from "mongoose";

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
} from "./sample-data.js";
import { advanceRun } from "./logic.js";
import { appendVersion, rollbackVersion } from "./versions.js";
import type {
  Dataset,
  Experiment,
  KnowledgePage,
  LibraryDocument,
  ResearchRun,
  Settings,
  Skill,
  Thread,
  VersionedItem,
  WorkflowConfig,
} from "./types.js";

const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const uid = () => randomUUID().slice(0, 8);
const today = () => new Date().toISOString().slice(0, 10);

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

type Kind = keyof typeof db;

/**
 * MongoDB persistence: each record is one document in `rag_starter_records`,
 * loaded at boot and rewritten after each change. One user's dataset is small
 * enough that this keeps every write simple. Without MONGODB_URI the store
 * stays in memory only.
 */
const persistence = process.env.MONGODB_URI
  ? {
      uri: process.env.MONGODB_URI,
      connected: false,
      async collection() {
        if (!mongoose.connection.readyState) await mongoose.connect(this.uri);
        return mongoose.connection.collection("rag_starter_records");
      },
      async load() {
        const records = await this.collection();
        for (const doc of await records.find().toArray()) {
          const kind = doc.kind as Kind;
          if (!(kind in db)) continue;
          const item = doc.data as { id: string };
          if (kind === "settings") Object.assign(db.settings, doc.data);
          else {
            const list = db[kind] as unknown as { id: string }[];
            if (!list.some((existing) => existing.id === item.id)) list.push(item as never);
          }
        }
      },
      async save(kind: Kind) {
        const records = await this.collection();
        const items = kind === "settings" ? [db.settings] : (db[kind] as unknown[]);
        await records.deleteMany({ kind });
        const docs = items.map((data) => ({ kind, data })) as unknown as Parameters<typeof records.insertMany>[0];
        if (docs.length) await records.insertMany(docs, { ordered: false });
      },
    }
  : null;

/** Original files live on disk (object storage when a bucket is configured later). */
const uploadsDir = process.env.UPLOADS_DIR ?? path.join(os.tmpdir(), "rag-starter-uploads");
let uploadsReady = false;

export const storeFile = async (bytes: Buffer, name: string): Promise<string> => {
  if (!uploadsReady) {
    await mkdir(uploadsDir, { recursive: true });
    uploadsReady = true;
  }
  const id = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
  await writeFile(path.join(uploadsDir, id), bytes);
  void name;
  return `/files/${id}`;
};

export const readStoredFile = (id: string) => {
  if (!/^[a-f0-9]{1,64}$/.test(id)) throw new Error("Unknown file");
  return readFileBytes(path.join(uploadsDir, id));
};

export const init = async () => {
  if (persistence && !persistence.connected) {
    await persistence.load();
    persistence.connected = true;
  }
};

const changed = (kind: Kind) => {
  void persistence?.save(kind);
};

// Dashboard

export const getDashboard = () => ({
  threads: clone(db.threads),
  runs: clone(db.runs),
  documents: clone(db.documents.filter((d) => d.status === "Active")),
  proposalCount: db.proposals.length,
  waitingRuns: clone(db.runs.filter((r) => r.status === "waiting")),
  spend: db.settings.spend,
  monthlyBudget: db.settings.monthlyBudget,
  alertThreshold: db.settings.alertThreshold,
});

// Chat

export const listThreads = () => clone(db.threads);
export const getThread = (threadId: string): Thread | null => clone(db.threads.find((t) => t.id === threadId) ?? null);

export const createThread = () => {
  const thread: Thread = { id: uid(), title: "New chat", updatedAt: today(), messages: [] };
  db.threads.unshift(thread);
  changed("threads");
  return clone(thread);
};

/** Persists one user message and the assistant reply that streamed after it. */
export const commitExchange = (threadId: string, userText: string, assistantText: string) => {
  const thread = db.threads.find((t) => t.id === threadId);
  if (!thread) throw new Error("Thread not found");
  const id = uid();
  thread.messages.push({ id, role: "user", text: userText, citations: [], scores: [], feedback: null });
  thread.messages.push({ id: uid(), role: "assistant", text: assistantText, citations: [], scores: [], feedback: null });
  if (thread.title === "New chat") thread.title = userText.slice(0, 48);
  thread.updatedAt = today();
  changed("threads");
  return clone(thread);
};

/** A message that could not be sent still belongs to the thread, so a retry can replace it. */
export const commitFailedMessage = (threadId: string, userText: string) => {
  const thread = db.threads.find((t) => t.id === threadId);
  if (!thread) throw new Error("Thread not found");
  thread.messages.push({ id: uid(), role: "user", text: userText, citations: [], scores: [], feedback: null });
  if (thread.title === "New chat") thread.title = userText.slice(0, 48);
  thread.updatedAt = today();
  changed("threads");
};

export const setFeedback = (threadId: string, messageId: string, value: "up" | "down") => {
  const thread = db.threads.find((t) => t.id === threadId);
  const message = thread?.messages.find((m) => m.id === messageId);
  if (message) message.feedback = value;
  if (value === "down" && thread && message) {
    const index = thread.messages.findIndex((m) => m.id === messageId);
    const question = thread.messages.slice(0, index).reverse().find((m) => m.role === "user");
    const dataset = db.datasets.find((d) => d.kind === "Chat feedback");
    dataset?.items.push([question?.text ?? "", message.text, today()]);
    if (dataset) changed("datasets");
  }
  changed("threads");
};

// Research

export const listRuns = () => clone(db.runs);

export const getRun = (runId: string): ResearchRun | null => {
  const index = db.runs.findIndex((r) => r.id === runId);
  if (index < 0) return null;
  db.runs[index] = advanceRun(db.runs[index]);
  return clone(db.runs[index]);
};

export const createRun = (prompt: string): ResearchRun => {
  const run: ResearchRun = {
    ...clone(seedRuns[0]),
    id: uid(),
    prompt,
    startedAt: today(),
    status: "waiting",
    tokensUsed: 0,
    dollarsUsed: 0,
  };
  db.runs.unshift(run);
  changed("runs");
  return clone(run);
};

export const submitAnswers = (runId: string, answers: Record<string, string>) => {
  const run = db.runs.find((r) => r.id === runId);
  if (!run) throw new Error("Run not found");
  run.answers = answers;
  run.enhancedBrief = `${run.prompt}. ${Object.values(answers).filter(Boolean).join(". ")}`;
  run.status = "brief";
  run.step = 1;
  changed("runs");
};

export const continueBrief = (runId: string, brief: string) => {
  const run = db.runs.find((r) => r.id === runId);
  if (!run) throw new Error("Run not found");
  run.enhancedBrief = brief;
  run.status = "running";
  run.step = 3;
  run.sections = [
    { id: uid(), goal: "Kickoff and scope", expectedOutput: "Summary with sources", status: "Researching", findings: "", sources: [] },
    { id: uid(), goal: "Process and assets", expectedOutput: "Checklist", status: "Queued", findings: "", sources: [] },
    { id: uid(), goal: "Risks and open questions", expectedOutput: "Risk list", status: "Queued", findings: "", sources: [] },
  ];
  changed("runs");
};

export const restartRun = (runId: string) => {
  const run = db.runs.find((r) => r.id === runId);
  if (!run) throw new Error("Run not found");
  run.status = "brief";
  run.step = 1;
  run.attempt = 1;
  changed("runs");
};

// Versioned records

/** The store's kind names for persistence, which differ from the collection names. */
const dbKind = {
  document: "documents",
  knowledge: "pages",
  prompt: "prompts",
  skill: "skills",
  workflow: "workflows",
  dataset: "datasets",
} as const satisfies Record<VersionedKind, Kind>;

const stores = {
  document: () => db.documents,
  knowledge: () => db.pages,
  prompt: () => db.prompts,
  skill: () => db.skills,
  workflow: () => db.workflows,
  dataset: () => db.datasets,
} as const;

export type VersionedKind = keyof typeof stores;
type AnyRecord = { id: string; versions: VersionedItem["versions"]; title?: string; name?: string };

const getVersionedItem = (kind: VersionedKind, id: string): VersionedItem | null => {
  const record = (stores[kind]() as unknown as AnyRecord[]).find((r) => r.id === id);
  return record ? clone({ ...record, kind, title: record.title ?? record.name ?? record.id }) : null;
};

export const listVersions = (kind: VersionedKind, id: string) => getVersionedItem(kind, id);

export const rollback = (kind: VersionedKind, id: string, versionId: string) => {
  const records = stores[kind]() as unknown as VersionedItem[];
  const index = records.findIndex((r) => r.id === id);
  if (index < 0) throw new Error("Record not found");
  records[index] = { ...records[index], ...rollbackVersion(records[index], versionId) };
  changed(dbKind[kind]);
};

// Library

const advanceIngestion = (doc: LibraryDocument) => {
  if (doc.ingestionStep < 5 && !doc.ingestionFailed) {
    doc.ingestionStep += 1;
    if (doc.ingestionStep === 5 && !doc.summary) doc.summary = `Summary generated for ${doc.title}.`;
  }
};

export const listDocuments = () => {
  db.documents.forEach(advanceIngestion);
  return clone(db.documents);
};

export const getDocument = (docId: string): LibraryDocument | null => {
  const doc = db.documents.find((d) => d.id === docId);
  if (doc) advanceIngestion(doc);
  return clone(doc ?? null);
};

export type DocumentFile = { name: string; type: string; uri?: string; mimeType?: string };

const versionFile = (file: DocumentFile) => ({ fileName: file.name, fileUri: file.uri, mimeType: file.mimeType });

export const uploadDocuments = (files: DocumentFile[]) => {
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
      updatedAt: today(),
      ingestionStep: 1,
      ingestionFailed: file.type === "unknown",
      versions: appendVersion([], "", "First version", "pwdesignhtx", today(), versionFile(file)),
      snippet: "",
    });
  });
  changed("documents");
};

/** Adds an uploaded file as a new head version, retaining every earlier version. */
export const uploadDocumentVersion = (docId: string, file: DocumentFile): LibraryDocument => {
  const doc = db.documents.find((d) => d.id === docId);
  if (!doc) throw new Error("Document not found");
  if (file.type === "unknown") throw new Error("Choose a PDF, DOCX, Markdown, HTML, text or image file.");
  doc.type = file.type;
  doc.updatedAt = today();
  doc.versions = appendVersion(doc.versions, "", "Uploaded new version", "pwdesignhtx", today(), versionFile(file));
  doc.summary = "";
  doc.suggestedTags = [];
  doc.ingestionStep = 1;
  doc.ingestionFailed = false;
  changed("documents");
  return clone(doc);
};

export const saveDocument = (
  docId: string,
  fields: Pick<LibraryDocument, "title" | "tags" | "collection" | "client" | "project">,
  changeNote: string,
) => {
  const doc = db.documents.find((d) => d.id === docId);
  if (!doc) throw new Error("Document not found");
  const latest = doc.versions[0];
  Object.assign(doc, fields);
  doc.updatedAt = today();
  doc.versions = appendVersion(doc.versions, latest?.content ?? doc.summary, changeNote, "pwdesignhtx", today(), {
    fileName: latest?.fileName,
    fileUri: latest?.fileUri,
    mimeType: latest?.mimeType,
  });
  changed("documents");
};

export type DocumentDownload = { content: string; fileName: string; mimeType: string; fileUri?: string };

/** The file URL is served by /files/:id; a bucket makes it a short-lived signed link later. */
export const getDocumentDownload = (docId: string): DocumentDownload => {
  const doc = db.documents.find((d) => d.id === docId);
  if (!doc) throw new Error("Document not found");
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

export const setDocumentStatus = (docId: string, status: "Active" | "Archived") => {
  const doc = db.documents.find((d) => d.id === docId);
  if (doc) doc.status = status;
  changed("documents");
};

export const resolveSuggestedTag = (docId: string, tag: string, accept: boolean) => {
  const doc = db.documents.find((d) => d.id === docId);
  if (!doc) return;
  doc.suggestedTags = doc.suggestedTags.filter((t) => t !== tag);
  if (accept && !doc.tags.includes(tag)) doc.tags.push(tag);
  changed("documents");
};

/** The Knowledge Curator's draft from a document waits in the approval queue. */
export const draftKnowledgePage = (docId: string) => {
  const doc = db.documents.find((d) => d.id === docId);
  if (!doc) throw new Error("Document not found");
  db.proposals.unshift({
    id: uid(),
    pageId: "new",
    pageTitle: `New page: ${doc.title}`,
    agent: "Knowledge Curator",
    source: `Document: ${doc.title}`,
    createdAt: today(),
    current: "",
    proposed: doc.summary || doc.versions[0]?.content || doc.title,
  });
  changed("proposals");
};

export const retryIngestion = (docId: string) => {
  const doc = db.documents.find((d) => d.id === docId);
  if (doc) {
    doc.ingestionFailed = false;
    doc.ingestionStep = Math.max(1, doc.ingestionStep);
    changed("documents");
  }
};

// Knowledge

export const listPages = () => clone(db.pages);

export const savePage = (pageId: string, title: string, text: string, changeNote: string) => {
  const page = db.pages.find((p) => p.id === pageId);
  if (!page) throw new Error("Page not found");
  page.title = title;
  page.updatedAt = today();
  page.versions = appendVersion(page.versions, text, changeNote);
  changed("pages");
};

export const createPage = (title: string): KnowledgePage => {
  const page: KnowledgePage = { id: uid(), title, category: "Process", status: "Active", updatedAt: today(), versions: appendVersion([], "", "First version") };
  db.pages.unshift(page);
  changed("pages");
  return clone(page);
};

export const setPageStatus = (pageId: string, status: "Active" | "Archived") => {
  const page = db.pages.find((p) => p.id === pageId);
  if (page) page.status = status;
  changed("pages");
};

export const listProposals = () => clone(db.proposals);

export const approveProposal = (proposalId: string) => {
  const index = db.proposals.findIndex((p) => p.id === proposalId);
  if (index < 0) return;
  const proposal = db.proposals[index];
  if (proposal.pageId === "new") {
    db.pages.unshift({
      id: uid(),
      title: proposal.pageTitle.replace("New page: ", ""),
      category: "Process",
      status: "Active",
      updatedAt: today(),
      versions: appendVersion([], proposal.proposed, "Approved proposal"),
    });
    changed("pages");
  } else {
    const page = db.pages.find((p) => p.id === proposal.pageId);
    if (page) page.versions = appendVersion(page.versions, proposal.proposed, `Approved: ${proposal.agent}`, proposal.agent);
    changed("pages");
  }
  db.proposals.splice(index, 1);
  changed("proposals");
};

export const rejectProposal = (proposalId: string) => {
  const index = db.proposals.findIndex((p) => p.id === proposalId);
  if (index >= 0) {
    db.proposals.splice(index, 1);
    changed("proposals");
  }
};

// Prompts, skills, workflows

export const listPrompts = () => clone(db.prompts);

export const savePrompt = (promptId: string, text: string, changeNote: string) => {
  const prompt = db.prompts.find((p) => p.id === promptId);
  if (!prompt) throw new Error("Prompt not found");
  prompt.versions = appendVersion(prompt.versions, text, changeNote);
  changed("prompts");
};

export const listSkills = () => clone(db.skills);

export const saveSkill = (skillId: string, fields: Pick<Skill, "name" | "description" | "loadMode" | "agents">, text: string, changeNote: string) => {
  const skill = db.skills.find((s) => s.id === skillId);
  if (!skill) throw new Error("Skill not found");
  Object.assign(skill, fields);
  skill.versions = appendVersion(skill.versions, text, changeNote);
  changed("skills");
};

export const createSkill = (name: string): Skill => {
  const skill: Skill = { id: uid(), name, description: "", loadMode: "On demand", agents: [], status: "Active", versions: appendVersion([], "# New skill\n", "First version") };
  db.skills.unshift(skill);
  changed("skills");
  return clone(skill);
};

export const setSkillStatus = (skillId: string, status: "Active" | "Archived") => {
  const skill = db.skills.find((s) => s.id === skillId);
  if (skill) skill.status = status;
  changed("skills");
};

export const listWorkflows = () => clone(db.workflows);

export const saveWorkflow = (config: WorkflowConfig, changeNote: string) => {
  const index = db.workflows.findIndex((w) => w.id === config.id);
  if (index < 0) throw new Error("Workflow not found");
  db.workflows[index] = {
    ...clone(config),
    versions: appendVersion(config.versions, JSON.stringify({ ...config, versions: undefined }, null, 2), changeNote),
  };
  changed("workflows");
};

// Evals

export const listDatasets = () => clone(db.datasets);

export const addDatasetItem = (datasetId: string, item: string[], changeNote: string) => {
  const dataset = db.datasets.find((d) => d.id === datasetId);
  if (!dataset) throw new Error("Dataset not found");
  dataset.items.push(item);
  dataset.versions = appendVersion(dataset.versions, JSON.stringify(dataset.items), changeNote);
  changed("datasets");
};

export const createDataset = (name: string, kind: Dataset["kind"]): Dataset => {
  const dataset: Dataset = {
    id: uid(),
    name,
    kind,
    columns: kind === "RAG" ? ["Question", "Expected answer", "Source documents"] : ["Input", "Expected output"],
    items: [],
    versions: appendVersion([], "[]", "First version"),
  };
  db.datasets.unshift(dataset);
  changed("datasets");
  return clone(dataset);
};

export const listExperiments = () => clone(db.experiments);

export const getExperiment = (experimentId: string): Experiment | null =>
  clone(db.experiments.find((e) => e.id === experimentId) ?? null);

export const compareExperiments = (ids: string[]) => clone(db.experiments.filter((e) => ids.includes(e.id)));

export const createExperiment = (datasetId: string, target: string, model: string): Experiment => {
  const dataset = db.datasets.find((d) => d.id === datasetId);
  if (!dataset) throw new Error("Dataset not found");
  const experiment: Experiment = {
    id: uid(),
    datasetId,
    datasetName: dataset.name,
    datasetVersion: dataset.versions[0].number,
    target,
    model,
    startedAt: today(),
    status: "Running",
    done: 0,
    total: dataset.items.length,
    pins: [{ label: "Answer prompt", value: "v2" }, { label: "Agent server commit", value: "a1c9f42" }],
    scores: [],
    baselineScore: 0.9,
    items: [],
  };
  db.experiments.unshift(experiment);
  changed("experiments");
  return clone(experiment);
};

// Settings

export const getSettings = () => clone(db.settings);

export const saveObservation = (observationId: string, text: string) => {
  const observation = db.settings.observations.find((o) => o.id === observationId);
  if (observation) observation.text = text;
  changed("settings");
};

export const deleteObservation = (observationId: string) => {
  db.settings.observations = db.settings.observations.filter((o) => o.id !== observationId);
  changed("settings");
};

export const saveModel = (agent: string, model: string) => {
  const entry = db.settings.models.find((m) => m.agent === agent);
  if (entry) entry.model = model;
  changed("settings");
};

export const saveBudget = (monthlyBudget: number, alertThreshold: number) => {
  db.settings.monthlyBudget = monthlyBudget;
  db.settings.alertThreshold = alertThreshold;
  changed("settings");
};
