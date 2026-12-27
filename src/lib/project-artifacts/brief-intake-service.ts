import { ProjectNotFoundError, type ProjectService } from "@/lib/projects/project-service";
import type { ArtifactService } from "./artifact-service";
import { briefIntakeInputSchema, type ProjectArtifact, type StructuredBrief } from "./schemas";

export type BriefIntakeWriter = {
  writeBrief: (input: {
    projectName: string;
    description: string;
    clientNotes?: string | null;
  }) => Promise<{ title: string; body: string; structuredBrief?: StructuredBrief }>;
};

export type BriefIntakeService = {
  generate: (input: {
    tenantId: string;
    projectId: string;
    source: string;
    correlationId: string;
    actorName: string;
  }) => Promise<ProjectArtifact>;
};

export const createBriefIntakeService = (
  projects: Pick<ProjectService, "get">,
  artifacts: Pick<ArtifactService, "createProjectBrief">,
  writer: BriefIntakeWriter,
): BriefIntakeService => ({
  generate: async ({ tenantId, projectId, source, correlationId, actorName }) => {
    const parsed = briefIntakeInputSchema.parse({ source });
    const project = await projects.get(tenantId, projectId);
    if (!project) throw new ProjectNotFoundError();

    const brief = await writer.writeBrief({
      projectName: project.name,
      description: parsed.source,
      clientNotes: null,
    });
    if (!brief.structuredBrief) {
      throw new Error("The brief writer returned no structured brief");
    }

    return artifacts.createProjectBrief({
      tenantId,
      projectId,
      title: brief.title,
      body: brief.body,
      structuredBrief: brief.structuredBrief,
      correlationId,
      actorName,
    });
  },
});
