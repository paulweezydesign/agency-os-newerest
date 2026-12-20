import { createTool } from "@mastra/core/tools";
import type { ToolExecutionContext } from "@mastra/core/tools";
import { z } from "zod";
import type { AgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import type { ExaClient } from "@/lib/exa/exa-client";
import type { KnowledgeBase } from "@/lib/rag/knowledge-base";
import {
  RESEARCH_SOURCE_PREFIX,
  ingestDocumentInputSchema,
  queryKnowledgeInputSchema,
} from "@/lib/rag/schemas";
import { logUnwrittenErrorEntry } from "./unwritten-error-entry";

export const exaSearchInputSchema = z.object({
  query: z.string().min(1),
  numResults: z.number().int().min(1).max(10).default(5),
});

type ToolRequestFields = {
  tenantId: string;
  correlationId: string;
};

const readRequestFields = (
  context?: ToolExecutionContext,
): ToolRequestFields => {
  const requestContext = context?.requestContext;
  const tenantId = requestContext?.get("tenantId");
  const correlationId = requestContext?.get("correlationId");

  if (typeof tenantId !== "string" || tenantId.length === 0) {
    throw new Error("requestContext.tenantId is required");
  }

  if (typeof correlationId !== "string" || correlationId.length === 0) {
    throw new Error("requestContext.correlationId is required");
  }

  return { tenantId, correlationId };
};

// Operators ingest into the same Tenant knowledge base (POST /api/rag/ingest), and an
// ingest replaces the document with that sourceId: web content steering the agent
// must never be able to name an operator's document.

const researchSourceId = (sourceId: string): string =>
  sourceId.startsWith(RESEARCH_SOURCE_PREFIX)
    ? sourceId
    : `${RESEARCH_SOURCE_PREFIX}${sourceId}`;

export type ResearchToolDeps = {
  actionLogs: AgentActionLogRepository;
  exa: ExaClient;
  knowledgeBase: KnowledgeBase;
};

export const createExaSearchTool = (deps: ResearchToolDeps) =>
  createTool({
    id: "exaSearch",
    description: "Search the web via Exa for research evidence.",
    inputSchema: exaSearchInputSchema,
    execute: async (input, context) => {
      const { tenantId, correlationId } = readRequestFields(context);

      try {
        const results = await deps.exa.search(input);
        await deps.actionLogs.append({
          tenantId,
          agentName: "research",
          toolName: "exaSearch",
          input,
          output: { results },
          status: "success",
          correlationId,
        });
        return { results };
      } catch (error) {
        await deps.actionLogs.append({
          tenantId,
          agentName: "research",
          toolName: "exaSearch",
          input,
          output: {
            error: error instanceof Error ? error.message : "Unknown error",
          },
          status: "error",
          correlationId,
        }).catch(logUnwrittenErrorEntry("research", "exaSearch", correlationId));
        throw error;
      }
    },
  });

export const createIngestDocumentTool = (deps: ResearchToolDeps) =>
  createTool({
    id: "ingestDocument",
    description: `Ingest a document into the tenant knowledge base. Its sourceId is stored with the "${RESEARCH_SOURCE_PREFIX}" prefix, so this tool adds or replaces only the Research agent's own documents and never an operator's. Ingesting the same sourceId again replaces that research document.`,
    inputSchema: ingestDocumentInputSchema,
    execute: async (input, context) => {
      const { tenantId, correlationId } = readRequestFields(context);

      try {
        const doc = await deps.knowledgeBase.ingest(tenantId, {
          ...input,
          sourceId: researchSourceId(input.sourceId),
        });
        await deps.actionLogs.append({
          tenantId,
          agentName: "research",
          toolName: "ingestDocument",
          input,
          output: { id: doc.id, sourceId: doc.sourceId },
          status: "success",
          correlationId,
        });
        return { id: doc.id, sourceId: doc.sourceId };
      } catch (error) {
        await deps.actionLogs.append({
          tenantId,
          agentName: "research",
          toolName: "ingestDocument",
          input,
          output: {
            error: error instanceof Error ? error.message : "Unknown error",
          },
          status: "error",
          correlationId,
        }).catch(logUnwrittenErrorEntry("research", "ingestDocument", correlationId));
        throw error;
      }
    },
  });

export const createQueryKnowledgeTool = (deps: ResearchToolDeps) =>
  createTool({
    id: "queryKnowledge",
    description:
      "Query ingested knowledge and return an answer with source attribution.",
    inputSchema: queryKnowledgeInputSchema,
    execute: async (input, context) => {
      const { tenantId, correlationId } = readRequestFields(context);

      try {
        const result = await deps.knowledgeBase.query(tenantId, input);
        await deps.actionLogs.append({
          tenantId,
          agentName: "research",
          toolName: "queryKnowledge",
          input,
          output: result,
          status: "success",
          correlationId,
        });
        return result;
      } catch (error) {
        await deps.actionLogs.append({
          tenantId,
          agentName: "research",
          toolName: "queryKnowledge",
          input,
          output: {
            error: error instanceof Error ? error.message : "Unknown error",
          },
          status: "error",
          correlationId,
        }).catch(logUnwrittenErrorEntry("research", "queryKnowledge", correlationId));
        throw error;
      }
    },
  });

export const createResearchTools = (deps: ResearchToolDeps) => ({
  exaSearch: createExaSearchTool(deps),
  ingestDocument: createIngestDocumentTool(deps),
  queryKnowledge: createQueryKnowledgeTool(deps),
});
