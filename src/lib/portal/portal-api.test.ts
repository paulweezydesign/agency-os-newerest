import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createInMemoryAgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import { DEFAULT_TENANT_ID, SEED_CLIENT_ID } from "@/lib/auth/seed-users";
import type { AuthSession } from "@/lib/auth/session-context";
import { createInMemoryClientRepository } from "@/lib/clients/client-repository";
import { createClientService } from "@/lib/clients/client-service";
import { createInMemoryArtifactRepository } from "@/lib/project-artifacts/artifact-repository";
import { createArtifactService } from "@/lib/project-artifacts/artifact-service";
import type { SentSowReader } from "@/lib/project-artifacts/sent-sows";
import { createInMemoryBudgetAlertRepository } from "@/lib/projects/budget-alert-repository";
import { createInMemoryProjectRepository } from "@/lib/projects/project-repository";
import { createProjectService } from "@/lib/projects/project-service";
import {
  handleGetPortalProject,
  handleListPortalProjects,
} from "./portal-api";

const createStores = () => {
  const clients = createClientService(createInMemoryClientRepository());
  const projects = createProjectService(
    createInMemoryProjectRepository(),
    clients,
    createInMemoryBudgetAlertRepository(),
  );
  const artifacts = createArtifactService(
    createInMemoryArtifactRepository(),
    projects,
    createInMemoryAgentActionLogRepository(),
    {
      request: async () => {
        throw new Error("not used");
      },
    },
  );
  // `${tenantId}:${artifactId}` of each SOW whose send reached the Client.
  const sent = new Set<string>();
  const sentSows: SentSowReader = {
    listSent: async (tenantId, artifactIds) =>
      artifactIds.filter((id) => sent.has(`${tenantId}:${id}`)),
  };

  return { clients, projects, artifacts, sentSows, sent };
};

const setup = async () => {
  const stores = createStores();
  const { clients, projects, artifacts } = stores;

  await clients.create({
    tenantId: "tenant-default",
    id: SEED_CLIENT_ID,
    name: "Acme Co",
  });

  const project = await projects.create({
    tenantId: "tenant-default",
    clientId: SEED_CLIENT_ID,
    name: "Portal Project",
    budget: 1000,
    timelineStart: "2026-01-01",
    timelineEnd: "2026-02-01",
  });

  await artifacts.createProjectBrief({
    tenantId: "tenant-default",
    projectId: project.id,
    title: "Brief",
    body: "Scope",
    correlationId: "c1",
    actorName: "operator",
  });

  return { ...stores, project };
};

describe("portal-api", () => {
  it("lists projects for the seed client user", async () => {
    const { clients, projects } = await setup();

    const result = await handleListPortalProjects({
      session: {
        user: {
          id: "user-client",
          role: "client",
          tenantId: "tenant-default",
        },
      },
      clients,
      projects,
    });

    expect(result.status).toBe(200);
    if (result.status === 200) {
      expect(result.body).toHaveLength(1);
      expect(result.body[0]?.name).toBe("Portal Project");
    }
  });

  it("denies operators from portal APIs", async () => {
    const { clients, projects } = await setup();

    const result = await handleListPortalProjects({
      session: {
        user: {
          id: "user-operator",
          role: "agent-operator",
          tenantId: "tenant-default",
        },
      },
      clients,
      projects,
    });

    expect(result.status).toBe(403);
  });

  it("returns the owning client's project with only the SOWs whose send reached them", async () => {
    const { clients, projects, artifacts, sentSows, sent, project } = await setup();
    const write = {
      tenantId: "tenant-default",
      projectId: project.id,
      correlationId: "c2",
      actorName: "operator",
    };
    await artifacts.generateSOW({ ...write, title: "Draft SOW", body: "Not sent yet" });
    const sentSow = await artifacts.generateSOW({ ...write, title: "SOW", body: "Sent" });
    sent.add(`tenant-default:${sentSow.id}`);

    const result = await handleGetPortalProject({
      session: {
        user: {
          id: "user-client",
          role: "client",
          tenantId: "tenant-default",
        },
      },
      clients,
      projects,
      artifacts,
      sentSows,
      projectId: project.id,
    });

    expect(result.status).toBe(200);
    if (result.status === 200) {
      expect(result.body.project.id).toBe(project.id);
      expect(result.body.artifacts).toEqual([sentSow]);
    }
  });

  it("counts only the SOW sends recorded in the Client's own tenant", async () => {
    const { clients, projects, artifacts, sentSows, sent } = createStores();
    const tenantId = "tenant-other";
    await clients.create({ tenantId, id: SEED_CLIENT_ID, name: "Acme Co" });
    const project = await projects.create({
      tenantId,
      clientId: SEED_CLIENT_ID,
      name: "Portal Project",
      budget: 1000,
      timelineStart: "2026-01-01",
      timelineEnd: "2026-02-01",
    });
    const write = { tenantId, projectId: project.id, correlationId: "c3", actorName: "operator" };
    const unsent = await artifacts.generateSOW({ ...write, title: "Draft SOW", body: "Not sent yet" });
    const sentSow = await artifacts.generateSOW({ ...write, title: "SOW", body: "Sent" });
    sent.add(`${tenantId}:${sentSow.id}`);
    sent.add(`tenant-default:${unsent.id}`);

    const result = await handleGetPortalProject({
      session: { user: { id: "user-client", role: "client", tenantId } },
      clients,
      projects,
      artifacts,
      sentSows,
      projectId: project.id,
    });

    expect(result).toMatchObject({ status: 200, body: { artifacts: [sentSow] } });
  });

  it("hides other clients' projects", async () => {
    const { clients, projects, artifacts, sentSows } = await setup();
    const other = await clients.create({
      tenantId: "tenant-default",
      name: "Other",
    });
    const otherProject = await projects.create({
      tenantId: "tenant-default",
      clientId: other.id,
      name: "Secret",
      budget: 10,
      timelineStart: "2026-01-01",
      timelineEnd: "2026-01-02",
    });

    const result = await handleGetPortalProject({
      session: {
        user: {
          id: "user-client",
          role: "client",
          tenantId: "tenant-default",
        },
      },
      clients,
      projects,
      artifacts,
      sentSows,
      projectId: otherProject.id,
    });

    expect(result.status).toBe(404);
  });
});

type Stores = ReturnType<typeof createStores>;

type PortalHandler = {
  label: string;
  handle: (session: AuthSession, stores: Stores) => Promise<{ status: number }>;
};

const portalHandlers: PortalHandler[] = [
  {
    label: "handleListPortalProjects",
    handle: (session, { clients, projects }) =>
      handleListPortalProjects({ session, clients, projects }),
  },
  {
    label: "handleGetPortalProject",
    handle: (session, stores) =>
      handleGetPortalProject({ session, ...stores, projectId: "project-synthetic" }),
  },
];

const refusedCallers: [string, AuthSession, 401 | 403][] = [
  ["a signed-out caller", null, 401],
  [
    "an agent operator",
    { user: { id: "user-operator", role: "agent-operator", tenantId: DEFAULT_TENANT_ID } },
    403,
  ],
  [
    "a Client user with no linked Client",
    { user: { id: "user-unlinked", role: "client", tenantId: DEFAULT_TENANT_ID } },
    401,
  ],
];

const demoClientUser: AuthSession = {
  user: { id: "user-client", role: "client", tenantId: DEFAULT_TENANT_ID },
};

const exampleClient = ({ clients }: Stores) =>
  clients.get(DEFAULT_TENANT_ID, SEED_CLIENT_ID);

describe.each(portalHandlers)("$label and the example Client", ({ handle }) => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  describe("with local demo sign-in on", () => {
    beforeEach(() => {
      vi.stubEnv("NODE_ENV", "development");
      vi.stubEnv("AGENCYOS_ENABLE_DEMO_AUTH", "true");
    });

    it.each(refusedCallers)(
      "refuses %s before it writes the example Client",
      async (_caller, session, status) => {
        const stores = createStores();

        const result = await handle(session, stores);

        expect(result.status).toBe(status);
        expect(await exampleClient(stores)).toBeNull();
      },
    );

    it("creates the example Client for the demo Client user before it answers", async () => {
      const stores = createStores();
      const create = stores.clients.create;
      // A real store answers later than the in-memory one. The browser check
      // creates a Project for this Client as soon as the first portal page answers.
      vi.spyOn(stores.clients, "create").mockImplementation(async (input) => {
        await new Promise((resolve) => setTimeout(resolve, 0));
        return create(input);
      });

      await handle(demoClientUser, stores);

      expect(await exampleClient(stores)).toMatchObject({ name: "Acme Co" });
    });
  });

  it.each([
    ["on a production build, even with the demo flag on", "production", "true"],
    ["in development without the demo flag", "development", undefined],
  ])("does not create the example Client %s", async (_build, nodeEnv, demoFlag) => {
    vi.stubEnv("NODE_ENV", nodeEnv);
    vi.stubEnv("AGENCYOS_ENABLE_DEMO_AUTH", demoFlag);
    const stores = createStores();

    await handle(demoClientUser, stores);

    expect(await exampleClient(stores)).toBeNull();
  });
});
