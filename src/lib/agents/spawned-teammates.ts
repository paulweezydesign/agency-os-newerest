import type { ClientService } from "@/lib/clients/client-service";
import type { ProjectService } from "@/lib/projects/project-service";
import type { SpawnService } from "./spawn-service";

/** A specialist the Project Manager brought onto the team, as the dashboard shows it. */
export type SpawnedTeammateProfile = {
  id: string;
  specialization: string;
  justification: string;
  projectId: string;
  projectName: string;
  clientName: string;
};

type Deps = {
  clientService: Pick<ClientService, "list">;
  projectService: Pick<ProjectService, "listByClient">;
  spawnService: Pick<SpawnService, "listByProject">;
};

/** Every specialist in the Tenant, grouped by Client then Project, oldest first within each. */
export const listSpawnedTeammates = async (
  tenantId: string,
  { clientService, projectService, spawnService }: Deps,
): Promise<SpawnedTeammateProfile[]> => {
  const clients = await clientService.list(tenantId);
  const perClient = await Promise.all(
    clients.map(async (client) => {
      const projects = await projectService.listByClient(tenantId, client.id);
      const perProject = await Promise.all(
        projects.map(async (project) =>
          (await spawnService.listByProject(tenantId, project.id))
            .slice()
            .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
            .map(
              (agent): SpawnedTeammateProfile => ({
                id: agent.id,
                specialization: agent.specialization,
                justification: agent.justification,
                projectId: project.id,
                projectName: project.name,
                clientName: client.name,
              }),
            ),
        ),
      );
      return perProject.flat();
    }),
  );
  return perClient.flat();
};

/** One specialist with its Project's name, or null when this Tenant has none by that id. */
export const getSpawnedTeammate = async (
  tenantId: string,
  id: string,
  {
    spawnService,
    projectService,
  }: {
    spawnService: Pick<SpawnService, "getByTenantAndId">;
    projectService: Pick<ProjectService, "get">;
  },
): Promise<(Omit<SpawnedTeammateProfile, "clientName">) | null> => {
  const agent = await spawnService.getByTenantAndId(tenantId, id);
  if (!agent) return null;
  const project = await projectService.get(tenantId, agent.projectId);
  return {
    id: agent.id,
    specialization: agent.specialization,
    justification: agent.justification,
    projectId: agent.projectId,
    projectName: project?.name ?? "a Project",
  };
};

/**
 * An agent name from a URL segment. A specialist's name holds a colon
 * ("spawned:…"), which a link may send percent-encoded; a malformed escape
 * is left as it came.
 */
export const agentNameFromSegment = (segment: string): string => {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
};
