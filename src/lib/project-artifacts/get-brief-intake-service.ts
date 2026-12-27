import { createMastraKickoffWriter } from "@/lib/jobs/mastra-kickoff-writer";
import { getProjectService } from "@/lib/projects/get-project-service";
import { createBriefIntakeService, type BriefIntakeService } from "./brief-intake-service";
import { getArtifactService } from "./get-artifact-service";

let cached: BriefIntakeService | null = null;

export const getBriefIntakeService = async (): Promise<BriefIntakeService> => {
  if (cached) return cached;
  const [projects, artifacts] = await Promise.all([
    getProjectService(),
    getArtifactService(),
  ]);
  cached = createBriefIntakeService(
    projects,
    artifacts,
    createMastraKickoffWriter(),
  );
  return cached;
};
