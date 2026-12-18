import { createTool } from "@mastra/core/tools";
import type { ToolExecutionContext } from "@mastra/core/tools";
import { z } from "zod";
import type { AgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import type { ClientService } from "@/lib/clients/client-service";
import type { ProjectService } from "@/lib/projects/project-service";
import { PROJECT_MANAGER_AGENT_NAME } from "./task-tools";

export const findProjectsInputSchema = z.object({
  query: z
    .string()
    .trim()
    .optional()
    .describe(
      "Words from the Project or Client name exactly as the operator typed them, such as \"brand refresh\". Do not correct their spelling: saved names can have typos. Leave out to list every Project.",
    ),
});

export type ProjectLookupToolDeps = {
  clientService: Pick<ClientService, "list">;
  projectService: Pick<ProjectService, "listByClient">;
  actionLogs: AgentActionLogRepository;
  /** Who the action log names; the Project Manager unless a teammate uses the tool. */
  agentName?: string;
};

export type FoundProject = {
  projectId: string;
  name: string;
  clientId: string;
  clientName: string;
};

export type FindProjectsResult = {
  projects: FoundProject[];
  /** "close" when nothing matched every word and these match some words, allowing a typo. */
  match: "exact" | "close" | "all" | "none";
};

const readRequestFields = (context?: ToolExecutionContext) => {
  const tenantId = context?.requestContext?.get("tenantId");
  const correlationId = context?.requestContext?.get("correlationId");
  if (typeof tenantId !== "string" || tenantId.length === 0) {
    throw new Error("requestContext.tenantId is required");
  }
  if (typeof correlationId !== "string" || correlationId.length === 0) {
    throw new Error("requestContext.correlationId is required");
  }
  return { tenantId, correlationId };
};

const words = (value: string) =>
  value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean);

const haystackOf = (project: FoundProject) => `${project.name} ${project.clientName}`;

/** Every word of the query appears in the Project or Client name. */
const matchesExactly = (project: FoundProject, queryWords: string[]) => {
  const haystack = words(haystackOf(project)).join(" ");
  return queryWords.every((word) => haystack.includes(word));
};

/** Edit distance where swapping two neighbouring letters counts as one edit. */
const editDistance = (a: string, b: string): number => {
  const d = Array.from({ length: a.length + 1 }, (_, i) =>
    Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)),
  );
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[a.length][b.length];
};

/** A typo away: one edit for words of 4 to 7 letters, two for longer ones. */
const isCloseWord = (queryWord: string, nameWord: string) => {
  if (queryWord === nameWord) return true;
  if (nameWord.includes(queryWord) || queryWord.includes(nameWord)) {
    return Math.min(queryWord.length, nameWord.length) >= 3;
  }
  if (queryWord.length < 4) return false;
  return editDistance(queryWord, nameWord) <= (queryWord.length >= 8 ? 2 : 1);
};

/** How many query words are in the name, allowing a typo in each. */
const closeScore = (project: FoundProject, queryWords: string[]) => {
  const nameWords = words(haystackOf(project));
  return queryWords.filter((q) => nameWords.some((n) => isCloseWord(q, n))).length;
};

export const findProjectsIn = (
  all: FoundProject[],
  query: string,
): FindProjectsResult => {
  const queryWords = words(query);
  if (queryWords.length === 0) {
    return { projects: all, match: all.length > 0 ? "all" : "none" };
  }
  const exact = all.filter((p) => matchesExactly(p, queryWords));
  if (exact.length > 0) {
    return { projects: exact, match: "exact" };
  }
  const needed = Math.ceil(queryWords.length / 2);
  const scored = all
    .map((project) => ({ project, score: closeScore(project, queryWords) }))
    .filter(({ score }) => score >= needed)
    .sort((a, b) => b.score - a.score);
  return scored.length > 0
    ? { projects: scored.map(({ project }) => project), match: "close" }
    : { projects: [], match: "none" };
};

export const createFindProjectsTool = ({
  clientService,
  projectService,
  actionLogs,
  agentName = PROJECT_MANAGER_AGENT_NAME,
}: ProjectLookupToolDeps) =>
  createTool({
    id: "findProjects",
    description:
      "Find Projects in AgencyOS by Project or Client name and return their projectId. Call this before listTasks, createTask, readProjectDocuments or openPullRequestFromTask whenever you do not already have the projectId; never guess one from a name. match \"close\" means no name had every word, and these are near matches allowing typos: use the one the operator means, or ask if several fit.",
    inputSchema: findProjectsInputSchema,
    execute: async (input, context) => {
      const { tenantId, correlationId } = readRequestFields(context);
      const clients = await clientService.list(tenantId);
      const perClient = await Promise.all(
        clients.map(async (client) =>
          (await projectService.listByClient(tenantId, client.id)).map(
            (project): FoundProject => ({
              projectId: project.id,
              name: project.name,
              clientId: client.id,
              clientName: client.name,
            }),
          ),
        ),
      );
      const result = findProjectsIn(perClient.flat(), input.query ?? "");

      await actionLogs.append({
        tenantId,
        agentName,
        toolName: "findProjects",
        input,
        output: result,
        status: "success",
        correlationId,
      });

      return result;
    },
  });

export const createProjectManagerLookupTools = (deps: ProjectLookupToolDeps) => ({
  findProjects: createFindProjectsTool(deps),
});
