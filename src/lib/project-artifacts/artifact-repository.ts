import { randomUUID } from "node:crypto";
import type { ArtifactKind, ProjectArtifact, StructuredBrief } from "./schemas";

export type ArtifactCreateRecord = {
  tenantId: string;
  projectId: string;
  kind: ArtifactKind;
  title: string;
  body: string;
  structuredBrief?: StructuredBrief;
};

export type ArtifactBriefUpdateRecord = {
  tenantId: string;
  projectId: string;
  artifactId: string;
  title: string;
  body: string;
  structuredBrief: StructuredBrief;
};

export type ArtifactRepository = {
  create: (input: ArtifactCreateRecord) => Promise<ProjectArtifact>;
  listByTenantAndProject: (
    tenantId: string,
    projectId: string,
  ) => Promise<ProjectArtifact[]>;
  getByTenantAndId: (
    tenantId: string,
    id: string,
  ) => Promise<ProjectArtifact | null>;
  updateBriefByTenantAndId: (
    input: ArtifactBriefUpdateRecord,
  ) => Promise<ProjectArtifact | null>;
};

export const createInMemoryArtifactRepository = (): ArtifactRepository => {
  const artifacts: ProjectArtifact[] = [];

  return {
    create: async (input) => {
      const artifact: ProjectArtifact = {
        id: randomUUID(),
        ...input,
        createdAt: new Date().toISOString(),
      };
      artifacts.push(artifact);
      return artifact;
    },
    listByTenantAndProject: async (tenantId, projectId) =>
      artifacts
        .filter(
          (artifact) =>
            artifact.tenantId === tenantId && artifact.projectId === projectId,
        )
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    getByTenantAndId: async (tenantId, id) =>
      artifacts.find(
        (artifact) => artifact.tenantId === tenantId && artifact.id === id,
      ) ?? null,
    updateBriefByTenantAndId: async (input) => {
      const index = artifacts.findIndex(
        (artifact) =>
          artifact.id === input.artifactId &&
          artifact.tenantId === input.tenantId &&
          artifact.projectId === input.projectId &&
          artifact.kind === "brief",
      );
      if (index < 0) return null;
      const updated: ProjectArtifact = {
        ...artifacts[index]!,
        title: input.title,
        body: input.body,
        structuredBrief: input.structuredBrief,
      };
      artifacts[index] = updated;
      return updated;
    },
  };
};
