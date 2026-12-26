import type { AgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import {
  InvalidPolicyGateRequestError,
  type PolicyGateService,
} from "@/lib/policy-gates/policy-gate-service";
import {
  ProjectNotFoundError,
  type ProjectService,
} from "@/lib/projects/project-service";
import type { ArtifactRepository } from "./artifact-repository";
import {
  createArtifactInputSchema,
  renderStructuredBrief,
  sendSowInputSchema,
  updateStructuredBriefInputSchema,
  type ArtifactKind,
  type ProjectArtifact,
  type StructuredBrief,
} from "./schemas";
import { requestSowSendGate } from "./send-sow";

export class ArtifactNotFoundError extends Error {
  constructor(message = "Artifact not found for tenant") {
    super(message);
    this.name = "ArtifactNotFoundError";
  }
}

export class ArtifactKindError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ArtifactKindError";
  }
}

export type ArtifactService = {
  createProjectBrief: (input: {
    tenantId: string;
    projectId: string;
    title: string;
    body: string;
    structuredBrief?: StructuredBrief;
    correlationId: string;
    actorName: string;
  }) => Promise<ProjectArtifact>;
  updateProjectBrief: (input: {
    tenantId: string;
    projectId: string;
    artifactId: string;
    title: string;
    structuredBrief: StructuredBrief;
    correlationId: string;
    actorName: string;
  }) => Promise<ProjectArtifact>;
  generateSOW: (input: {
    tenantId: string;
    projectId: string;
    title: string;
    body: string;
    correlationId: string;
    actorName: string;
  }) => Promise<ProjectArtifact>;
  buildMVPScaffold: (input: {
    tenantId: string;
    projectId: string;
    title: string;
    body: string;
    correlationId: string;
    actorName: string;
  }) => Promise<ProjectArtifact>;
  listByProject: (
    tenantId: string,
    projectId: string,
  ) => Promise<ProjectArtifact[]>;
  sendSowToClient: (input: {
    tenantId: string;
    projectId: string;
    artifactId: string;
    correlationId: string;
    actorName: string;
  }) => Promise<{ gateId: string; status: "pending" }>;
};

const createArtifactOfKind =
  (
    repository: ArtifactRepository,
    projects: Pick<ProjectService, "get">,
    actionLogs: AgentActionLogRepository,
    kind: ArtifactKind,
    toolName: string,
  ) =>
  async (input: {
    tenantId: string;
    projectId: string;
    title: string;
    body: string;
    structuredBrief?: StructuredBrief;
    correlationId: string;
    actorName: string;
  }) => {
    const parsed = createArtifactInputSchema.parse({
      title: input.title,
      body: input.body,
      structuredBrief: input.structuredBrief,
    });
    const project = await projects.get(input.tenantId, input.projectId);

    if (!project) {
      throw new ProjectNotFoundError();
    }

    try {
      const artifact = await repository.create({
        tenantId: input.tenantId,
        projectId: input.projectId,
        kind,
        title: parsed.title,
        body: kind === "brief" && parsed.structuredBrief
          ? renderStructuredBrief(parsed.structuredBrief)
          : parsed.body,
        ...(kind === "brief" && parsed.structuredBrief
          ? { structuredBrief: parsed.structuredBrief }
          : {}),
      });

      // The artifact is stored, so a lost entry must not answer an error: a
      // retry would store a second artifact. Only the error's class is logged:
      // a database error message can carry a host or connection string.
      await actionLogs.append({
        tenantId: input.tenantId,
        agentName: input.actorName,
        toolName,
        input: {
          projectId: input.projectId,
          title: parsed.title,
          kind,
        },
        output: { artifact },
        status: "success",
        correlationId: input.correlationId,
        projectId: input.projectId,
      }).catch((error: unknown) => {
        console.error(
          `[project-artifacts] artifact ${artifact.id} is stored, but the ${toolName} entry failed: ${
            error instanceof Error ? error.name : "unknown error"
          }`,
        );
      });

      return artifact;
    } catch (error) {
      await actionLogs.append({
        tenantId: input.tenantId,
        agentName: input.actorName,
        toolName,
        input: { projectId: input.projectId, kind },
        output: {
          error: error instanceof Error ? error.message : "Unknown error",
        },
        status: "error",
        correlationId: input.correlationId,
        projectId: input.projectId,
      });
      throw error;
    }
  };

export const createArtifactService = (
  repository: ArtifactRepository,
  projects: Pick<ProjectService, "get">,
  actionLogs: AgentActionLogRepository,
  policyGates: Pick<PolicyGateService, "request">,
): ArtifactService => ({
  createProjectBrief: createArtifactOfKind(
    repository,
    projects,
    actionLogs,
    "brief",
    "createProjectBrief",
  ),
  updateProjectBrief: async (input) => {
    const parsed = updateStructuredBriefInputSchema.parse({
      artifactId: input.artifactId,
      title: input.title,
      structuredBrief: input.structuredBrief,
    });
    const project = await projects.get(input.tenantId, input.projectId);
    if (!project) throw new ProjectNotFoundError();

    const existing = await repository.getByTenantAndId(
      input.tenantId,
      parsed.artifactId,
    );
    if (!existing || existing.projectId !== input.projectId) {
      throw new ArtifactNotFoundError();
    }
    if (existing.kind !== "brief") {
      throw new ArtifactKindError("Only project briefs can be edited");
    }

    try {
      const artifact = await repository.updateBriefByTenantAndId({
        tenantId: input.tenantId,
        projectId: input.projectId,
        artifactId: parsed.artifactId,
        title: parsed.title,
        body: renderStructuredBrief(parsed.structuredBrief),
        structuredBrief: parsed.structuredBrief,
      });
      if (!artifact) throw new ArtifactNotFoundError();

      await actionLogs.append({
        tenantId: input.tenantId,
        agentName: input.actorName,
        toolName: "updateProjectBrief",
        input: {
          projectId: input.projectId,
          artifactId: artifact.id,
          title: parsed.title,
          kind: "brief",
        },
        output: { artifact },
        status: "success",
        correlationId: input.correlationId,
        projectId: input.projectId,
      }).catch((error: unknown) => {
        console.error(
          "[project-artifacts] artifact " + artifact.id + " is stored, but the updateProjectBrief entry failed: " +
            (error instanceof Error ? error.name : "unknown error"),
        );
      });

      return artifact;
    } catch (error) {
      await actionLogs.append({
        tenantId: input.tenantId,
        agentName: input.actorName,
        toolName: "updateProjectBrief",
        input: {
          projectId: input.projectId,
          artifactId: parsed.artifactId,
          kind: "brief",
        },
        output: {
          error: error instanceof Error ? error.message : "Unknown error",
        },
        status: "error",
        correlationId: input.correlationId,
        projectId: input.projectId,
      });
      throw error;
    }
  },
  generateSOW: createArtifactOfKind(
    repository,
    projects,
    actionLogs,
    "sow",
    "generateSOW",
  ),
  buildMVPScaffold: createArtifactOfKind(
    repository,
    projects,
    actionLogs,
    "mvp_scaffold",
    "buildMVPScaffold",
  ),
  listByProject: (tenantId, projectId) =>
    repository.listByTenantAndProject(tenantId, projectId),
  sendSowToClient: async ({
    tenantId,
    projectId,
    artifactId,
    correlationId,
    actorName,
  }) => {
    const parsed = sendSowInputSchema.parse({ artifactId });
    const project = await projects.get(tenantId, projectId);

    if (!project) {
      throw new ProjectNotFoundError();
    }

    const artifact = await repository.getByTenantAndId(
      tenantId,
      parsed.artifactId,
    );

    if (!artifact || artifact.projectId !== projectId) {
      throw new ArtifactNotFoundError();
    }

    if (artifact.kind !== "sow") {
      throw new ArtifactKindError("Only SOW artifacts can be sent to a Client");
    }

    try {
      const gate = await requestSowSendGate({
        policyGates,
        tenantId,
        projectId,
        artifactId: artifact.id,
        title: artifact.title,
        requestedBy: actorName,
        correlationId,
      });

      // The gate is stored, so a lost entry must not answer an error: a retry
      // would queue a second sow_send gate. Only the error's class is logged:
      // a database error message can carry a host or connection string.
      await actionLogs.append({
        tenantId,
        agentName: actorName,
        toolName: "sendSowToClient",
        input: { projectId, artifactId: artifact.id },
        output: { gateId: gate.id, status: gate.status },
        status: "success",
        correlationId,
        projectId,
      }).catch((error: unknown) => {
        console.error(
          `[policy-gates] gate ${gate.id} is recorded, but the sendSowToClient entry failed: ${
            error instanceof Error ? error.name : "unknown error"
          }`,
        );
      });

      return { gateId: gate.id, status: "pending" as const };
    } catch (error) {
      await actionLogs.append({
        tenantId,
        agentName: actorName,
        toolName: "sendSowToClient",
        input: { projectId, artifactId: parsed.artifactId },
        output: {
          error: error instanceof Error ? error.message : "Unknown error",
        },
        status: "error",
        correlationId,
        projectId,
      });
      // handleSendSow answers an ArtifactKindError with 400 and its message,
      // for example when the Client has no usable contact email.
      throw error instanceof InvalidPolicyGateRequestError
        ? new ArtifactKindError(error.message)
        : error;
    }
  },
});
