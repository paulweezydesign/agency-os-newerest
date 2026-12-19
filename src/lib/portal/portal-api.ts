import type { AuthSession } from "@/lib/auth/session-context";
import { isLocalDemoAuthEnabled } from "@/lib/auth/operator-identity";
import {
  findSeedClientIdForUser,
} from "@/lib/auth/seed-users";
import { resolvePortalAccess } from "@/lib/auth/portal-access";
import type { ClientService } from "@/lib/clients/client-service";
import type { ProjectArtifact } from "@/lib/project-artifacts/schemas";
import type { ArtifactService } from "@/lib/project-artifacts/artifact-service";
import type { SentSowReader } from "@/lib/project-artifacts/sent-sows";
import type { Project } from "@/lib/projects/schemas";
import type { ProjectService } from "@/lib/projects/project-service";
import { ensureSeedPortalClient } from "./ensure-seed-client";

type ErrorBody = { error: string };

export type ApiResult<T> =
  | { status: 200; body: T }
  | { status: 401 | 403 | 404; body: ErrorBody };

const toPortalAuthError = (
  status: "redirect",
  to: string,
): ApiResult<never> => {
  if (to === "/signin") {
    return { status: 401, body: { error: "Unauthorized" } };
  }
  return { status: 403, body: { error: "Forbidden" } };
};

/**
 * The example Client belongs to the demo Client user, who exists only with
 * local demo sign-in. Runs after the access check, so a refused caller writes
 * nothing.
 */
const ensureExampleClientInLocalDemo = async (clients: ClientService) => {
  if (isLocalDemoAuthEnabled(process.env.NODE_ENV, process.env.AGENCYOS_ENABLE_DEMO_AUTH)) {
    await ensureSeedPortalClient(clients);
  }
};

export const handleListPortalProjects = async (input: {
  session: AuthSession;
  clients: ClientService;
  projects: ProjectService;
}): Promise<ApiResult<Project[]>> => {
  const access = resolvePortalAccess(
    input.session,
    findSeedClientIdForUser,
  );

  if (access.status === "redirect") {
    return toPortalAuthError(access.status, access.to);
  }

  await ensureExampleClientInLocalDemo(input.clients);
  const listed = await input.projects.listByClient(
    access.context.tenantId,
    access.context.clientId,
  );
  return { status: 200, body: listed };
};

export const handleGetPortalProject = async (input: {
  session: AuthSession;
  clients: ClientService;
  projects: ProjectService;
  artifacts: Pick<ArtifactService, "listByProject">;
  sentSows: SentSowReader;
  projectId: string;
}): Promise<
  ApiResult<{ project: Project; artifacts: ProjectArtifact[] }>
> => {
  const access = resolvePortalAccess(
    input.session,
    findSeedClientIdForUser,
  );

  if (access.status === "redirect") {
    return toPortalAuthError(access.status, access.to);
  }

  await ensureExampleClientInLocalDemo(input.clients);
  const project = await input.projects.get(
    access.context.tenantId,
    input.projectId,
  );

  if (!project || project.clientId !== access.context.clientId) {
    return { status: 404, body: { error: "Project not found" } };
  }

  const artifacts = await input.artifacts.listByProject(
    access.context.tenantId,
    project.id,
  );
  // Only a SOW whose send reached the Client. A brief, an MVP scaffold or a
  // SOW not yet sent stays the agency's.
  const sent = new Set(
    await input.sentSows.listSent(
      access.context.tenantId,
      artifacts.map((artifact) => artifact.id),
    ),
  );

  return {
    status: 200,
    body: {
      project,
      artifacts: artifacts.filter((artifact) => sent.has(artifact.id)),
    },
  };
};
