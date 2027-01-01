import { registerApiRoute } from "@mastra/core/server";
import type { Context } from "hono";

import * as store from "../domain/store.js";
import type { VersionedKind } from "../domain/store.js";

/**
 * The client's whole data surface, as HTTP. Custom routes live at the root;
 * Mastra's own agent routes stay under /api.
 */

const EXTENSIONS: Record<string, string> = {
  pdf: "pdf", docx: "docx", md: "markdown", markdown: "markdown", html: "html", htm: "html",
  txt: "text", png: "image", jpg: "image", jpeg: "image", webp: "image", gif: "image",
};

const fileTypeOf = (name: string) => {
  const extension = name.split(".").pop()?.toLowerCase() ?? "";
  return name.includes(".") ? (EXTENSIONS[extension] ?? "unknown") : "unknown";
};

const json = <T>(c: Context, value: T) => c.json(value);
const notFound = (c: Context, what: string) => c.json({ error: `${what} not found` }, 404);

const body = async <T,>(c: Context): Promise<T> => (await c.req.json()) as T;

const kinds: VersionedKind[] = ["document", "knowledge", "prompt", "skill", "workflow", "dataset"];

/** A stored file's metadata from an upload, saved to disk and served at /files/:id. */
const uploadedFile = async (c: Context, field: "file" | "files", index = 0) => {
  const form = await c.req.formData();
  const value = form.getAll(field)[index];
  if (!(value instanceof File)) throw new Error("No file in the request");
  const bytes = Buffer.from(await value.arrayBuffer());
  const uri = await store.storeFile(bytes, value.name);
  return { name: value.name, type: fileTypeOf(value.name), uri, mimeType: value.type || undefined };
};

export const apiRoutes = [
  registerApiRoute("/health", { method: "GET", handler: (c) => c.json({ ok: true, time: new Date().toISOString() }) }),

  // Dashboard

  registerApiRoute("/dashboard", { method: "GET", handler: (c) => json(c, store.getDashboard()) }),

  // Chat threads

  registerApiRoute("/threads", {
    method: "GET",
    handler: (c) => json(c, store.listThreads()),
  }),
  registerApiRoute("/threads", {
    method: "POST",
    handler: (c) => c.json(store.createThread(), 201),
  }),
  registerApiRoute("/threads/:id", {
    method: "GET",
    handler: (c) => {
      const thread = store.getThread(c.req.param("id"));
      return thread ? json(c, thread) : notFound(c, "Thread");
    },
  }),
  registerApiRoute("/threads/:id/exchange", {
    method: "POST",
    handler: async (c) => {
      const { userText, assistantText } = await body<{ userText: string; assistantText: string }>(c);
      return json(c, store.commitExchange(c.req.param("id"), userText, assistantText));
    },
  }),
  registerApiRoute("/threads/:id/failed", {
    method: "POST",
    handler: async (c) => {
      const { userText } = await body<{ userText: string }>(c);
      store.commitFailedMessage(c.req.param("id"), userText);
      return c.json({ ok: true });
    },
  }),
  registerApiRoute("/threads/:id/feedback", {
    method: "POST",
    handler: async (c) => {
      const { messageId, value } = await body<{ messageId: string; value: "up" | "down" }>(c);
      store.setFeedback(c.req.param("id"), messageId, value);
      return c.json({ ok: true });
    },
  }),

  // Research runs

  registerApiRoute("/runs", { method: "GET", handler: (c) => json(c, store.listRuns()) }),
  registerApiRoute("/runs", {
    method: "POST",
    handler: async (c) => c.json(store.createRun((await body<{ prompt: string }>(c)).prompt), 201),
  }),
  registerApiRoute("/runs/:id", {
    method: "GET",
    handler: (c) => {
      const run = store.getRun(c.req.param("id"));
      return run ? json(c, run) : notFound(c, "Run");
    },
  }),
  registerApiRoute("/runs/:id/answers", {
    method: "POST",
    handler: async (c) => {
      const { answers } = await body<{ answers: Record<string, string> }>(c);
      store.submitAnswers(c.req.param("id"), answers);
      return c.json({ ok: true });
    },
  }),
  registerApiRoute("/runs/:id/brief", {
    method: "POST",
    handler: async (c) => {
      const { brief } = await body<{ brief: string }>(c);
      store.continueBrief(c.req.param("id"), brief);
      return c.json({ ok: true });
    },
  }),
  registerApiRoute("/runs/:id/restart", {
    method: "POST",
    handler: (c) => {
      store.restartRun(c.req.param("id"));
      return c.json({ ok: true });
    },
  }),

  // Version history

  registerApiRoute("/versions/:kind/:id", {
    method: "GET",
    handler: (c) => {
      const item = store.listVersions(c.req.param("kind") as VersionedKind, c.req.param("id"));
      return item ? json(c, item) : notFound(c, "Record");
    },
  }),
  registerApiRoute("/versions/:kind/:id/rollback", {
    method: "POST",
    handler: async (c) => {
      const { versionId } = await body<{ versionId: string }>(c);
      store.rollback(c.req.param("kind") as VersionedKind, c.req.param("id"), versionId);
      return c.json({ ok: true });
    },
  }),

  // Library

  registerApiRoute("/documents", { method: "GET", handler: (c) => json(c, store.listDocuments()) }),
  registerApiRoute("/documents/upload", {
    method: "POST",
    handler: async (c) => {
      const form = await c.req.formData();
      const files = form.getAll("files").filter((f): f is File => f instanceof File);
      const saved = await Promise.all(files.map(async (file) => uploadedFile(c, "files", files.indexOf(file))));
      store.uploadDocuments(saved.map(({ name, type, uri, mimeType }) => ({ name, type, uri, mimeType })));
      return c.json({ ok: true }, 201);
    },
  }),
  registerApiRoute("/documents/:id", {
    method: "GET",
    handler: (c) => {
      const document = store.getDocument(c.req.param("id"));
      return document ? json(c, document) : notFound(c, "Document");
    },
  }),
  registerApiRoute("/documents/:id/version", {
    method: "POST",
    handler: async (c) => {
      const file = await uploadedFile(c, "file");
      return json(c, store.uploadDocumentVersion(c.req.param("id"), file));
    },
  }),
  registerApiRoute("/documents/:id/save", {
    method: "POST",
    handler: async (c) => {
      const { fields, changeNote } = await body<{ fields: Parameters<typeof store.saveDocument>[1]; changeNote: string }>(c);
      store.saveDocument(c.req.param("id"), fields, changeNote);
      return c.json({ ok: true });
    },
  }),
  registerApiRoute("/documents/:id/status", {
    method: "POST",
    handler: async (c) => {
      const { status } = await body<{ status: "Active" | "Archived" }>(c);
      store.setDocumentStatus(c.req.param("id"), status);
      return c.json({ ok: true });
    },
  }),
  registerApiRoute("/documents/:id/tag", {
    method: "POST",
    handler: async (c) => {
      const { tag, accept } = await body<{ tag: string; accept: boolean }>(c);
      store.resolveSuggestedTag(c.req.param("id"), tag, accept);
      return c.json({ ok: true });
    },
  }),
  registerApiRoute("/documents/:id/retry-ingestion", {
    method: "POST",
    handler: (c) => {
      store.retryIngestion(c.req.param("id"));
      return c.json({ ok: true });
    },
  }),
  registerApiRoute("/documents/:id/draft-knowledge", {
    method: "POST",
    handler: (c) => {
      store.draftKnowledgePage(c.req.param("id"));
      return c.json({ ok: true }, 201);
    },
  }),
  registerApiRoute("/documents/:id/download", {
    method: "GET",
    handler: (c) => json(c, store.getDocumentDownload(c.req.param("id"))),
  }),
  registerApiRoute("/files/:id", {
    method: "GET",
    handler: async (c) => {
      const bytes = await store.readStoredFile(c.req.param("id"));
      return c.body(new Uint8Array(bytes), 200, { "content-type": "application/octet-stream" });
    },
  }),

  // Knowledge

  registerApiRoute("/pages", { method: "GET", handler: (c) => json(c, store.listPages()) }),
  registerApiRoute("/pages", {
    method: "POST",
    handler: async (c) => c.json(store.createPage((await body<{ title: string }>(c)).title), 201),
  }),
  registerApiRoute("/pages/:id/save", {
    method: "POST",
    handler: async (c) => {
      const { title, text, changeNote } = await body<{ title: string; text: string; changeNote: string }>(c);
      store.savePage(c.req.param("id"), title, text, changeNote);
      return c.json({ ok: true });
    },
  }),
  registerApiRoute("/pages/:id/status", {
    method: "POST",
    handler: async (c) => {
      const { status } = await body<{ status: "Active" | "Archived" }>(c);
      store.setPageStatus(c.req.param("id"), status);
      return c.json({ ok: true });
    },
  }),
  registerApiRoute("/proposals", { method: "GET", handler: (c) => json(c, store.listProposals()) }),
  registerApiRoute("/proposals/:id/approve", {
    method: "POST",
    handler: (c) => {
      store.approveProposal(c.req.param("id"));
      return c.json({ ok: true });
    },
  }),
  registerApiRoute("/proposals/:id/reject", {
    method: "POST",
    handler: (c) => {
      store.rejectProposal(c.req.param("id"));
      return c.json({ ok: true });
    },
  }),

  // Prompts, skills, workflows

  registerApiRoute("/prompts", { method: "GET", handler: (c) => json(c, store.listPrompts()) }),
  registerApiRoute("/prompts/:id/save", {
    method: "POST",
    handler: async (c) => {
      const { text, changeNote } = await body<{ text: string; changeNote: string }>(c);
      store.savePrompt(c.req.param("id"), text, changeNote);
      return c.json({ ok: true });
    },
  }),
  registerApiRoute("/skills", { method: "GET", handler: (c) => json(c, store.listSkills()) }),
  registerApiRoute("/skills", {
    method: "POST",
    handler: async (c) => c.json(store.createSkill((await body<{ name: string }>(c)).name), 201),
  }),
  registerApiRoute("/skills/:id/save", {
    method: "POST",
    handler: async (c) => {
      const { fields, text, changeNote } = await body<{
        fields: Parameters<typeof store.saveSkill>[1];
        text: string;
        changeNote: string;
      }>(c);
      store.saveSkill(c.req.param("id"), fields, text, changeNote);
      return c.json({ ok: true });
    },
  }),
  registerApiRoute("/skills/:id/status", {
    method: "POST",
    handler: async (c) => {
      const { status } = await body<{ status: "Active" | "Archived" }>(c);
      store.setSkillStatus(c.req.param("id"), status);
      return c.json({ ok: true });
    },
  }),
  registerApiRoute("/workflows", { method: "GET", handler: (c) => json(c, store.listWorkflows()) }),
  registerApiRoute("/workflows/:id/save", {
    method: "POST",
    handler: async (c) => {
      const { config, changeNote } = await body<{ config: Parameters<typeof store.saveWorkflow>[0]; changeNote: string }>(c);
      store.saveWorkflow(config, changeNote);
      return c.json({ ok: true });
    },
  }),

  // Evals

  registerApiRoute("/datasets", { method: "GET", handler: (c) => json(c, store.listDatasets()) }),
  registerApiRoute("/datasets", {
    method: "POST",
    handler: async (c) => {
      const { name, kind } = await body<{ name: string; kind: Parameters<typeof store.createDataset>[1] }>(c);
      return c.json(store.createDataset(name, kind), 201);
    },
  }),
  registerApiRoute("/datasets/:id/items", {
    method: "POST",
    handler: async (c) => {
      const { item, changeNote } = await body<{ item: string[]; changeNote: string }>(c);
      store.addDatasetItem(c.req.param("id"), item, changeNote);
      return c.json({ ok: true }, 201);
    },
  }),
  registerApiRoute("/experiments", { method: "GET", handler: (c) => json(c, store.listExperiments()) }),
  registerApiRoute("/experiments", {
    method: "POST",
    handler: async (c) => {
      const { datasetId, target, model } = await body<{ datasetId: string; target: string; model: string }>(c);
      return c.json(store.createExperiment(datasetId, target, model), 201);
    },
  }),
  registerApiRoute("/experiments/compare", {
    method: "POST",
    handler: async (c) => json(c, store.compareExperiments((await body<{ ids: string[] }>(c)).ids)),
  }),
  registerApiRoute("/experiments/:id", {
    method: "GET",
    handler: (c) => {
      const experiment = store.getExperiment(c.req.param("id"));
      return experiment ? json(c, experiment) : notFound(c, "Experiment");
    },
  }),

  // Settings

  registerApiRoute("/settings", { method: "GET", handler: (c) => json(c, store.getSettings()) }),
  registerApiRoute("/settings/observation", {
    method: "POST",
    handler: async (c) => {
      const { id, text } = await body<{ id: string; text: string }>(c);
      store.saveObservation(id, text);
      return c.json({ ok: true });
    },
  }),
  registerApiRoute("/settings/observation/:id/delete", {
    method: "POST",
    handler: (c) => {
      store.deleteObservation(c.req.param("id"));
      return c.json({ ok: true });
    },
  }),
  registerApiRoute("/settings/model", {
    method: "POST",
    handler: async (c) => {
      const { agent, model } = await body<{ agent: string; model: string }>(c);
      store.saveModel(agent, model);
      return c.json({ ok: true });
    },
  }),
  registerApiRoute("/settings/budget", {
    method: "POST",
    handler: async (c) => {
      const { monthlyBudget, alertThreshold } = await body<{ monthlyBudget: number; alertThreshold: number }>(c);
      store.saveBudget(monthlyBudget, alertThreshold);
      return c.json({ ok: true });
    },
  }),
];
