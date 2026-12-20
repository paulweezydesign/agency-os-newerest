import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { auth } from "@/auth";
import { createInMemoryAgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import { DEFAULT_TENANT_ID, SEED_CLIENT_ID } from "@/lib/auth/seed-users";
import { createInMemoryClientRepository } from "@/lib/clients/client-repository";
import { createClientService } from "@/lib/clients/client-service";
import { createInMemoryArtifactRepository } from "@/lib/project-artifacts/artifact-repository";
import { createArtifactService } from "@/lib/project-artifacts/artifact-service";
import { createInMemoryBudgetAlertRepository } from "@/lib/projects/budget-alert-repository";
import { createInMemoryProjectRepository } from "@/lib/projects/project-repository";
import { createProjectService } from "@/lib/projects/project-service";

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
  return { clients, projects, artifacts };
};

const mocks = vi.hoisted(() => ({
  stores: undefined as ReturnType<typeof createStores> | undefined,
  // `${tenantId}:${artifactId}` of each SOW whose send reached the Client.
  sent: new Set<string>(),
}));

vi.mock("@/auth", () => ({ auth: vi.fn() }));
vi.mock("next/navigation", () => ({
  notFound: vi.fn(() => {
    throw new Error("notFound");
  }),
  redirect: vi.fn((to: string) => {
    throw new Error(`redirect:${to}`);
  }),
}));
vi.mock("@/lib/clients/get-client-service", () => ({
  getClientService: async () => mocks.stores!.clients,
}));
vi.mock("@/lib/projects/get-project-service", () => ({
  getProjectService: async () => mocks.stores!.projects,
}));
vi.mock("@/lib/project-artifacts/get-artifact-service", () => ({
  getArtifactService: async () => mocks.stores!.artifacts,
}));
vi.mock("@/lib/project-artifacts/sent-sows", () => ({
  createMongooseSentSowReader: () => ({
    listSent: async (tenantId: string, artifactIds: string[]) =>
      artifactIds.filter((id) => mocks.sent.has(`${tenantId}:${id}`)),
  }),
}));
vi.mock("@/lib/design-reviews/get-design-review-service", () => ({
  getDesignReviewService: async () => ({ listByProject: async () => [] }),
}));
vi.mock("@/lib/stripe/deposit-request-mongoose-repository", () => ({
  createMongooseDepositRequestRepository: () => ({ listByProject: async () => [] }),
}));

import PortalProjectPage from "./page";

const createPortalProject = async () => {
  const { clients, projects } = mocks.stores!;
  await clients.create({ tenantId: DEFAULT_TENANT_ID, id: SEED_CLIENT_ID, name: "Acme Co" });
  return projects.create({
    tenantId: DEFAULT_TENANT_ID,
    clientId: SEED_CLIENT_ID,
    name: "Website rebuild",
    budget: 12000,
    timelineStart: "2026-01-05",
    timelineEnd: "2026-03-27",
  });
};

const render = async (projectId: string) =>
  renderToStaticMarkup(await PortalProjectPage({ params: Promise.resolve({ projectId }) }));

describe("portal Project page", () => {
  beforeEach(() => {
    mocks.stores = createStores();
    mocks.sent.clear();
    vi.mocked(auth as unknown as () => Promise<unknown>).mockResolvedValue({
      user: { id: "user-client", role: "client", tenantId: DEFAULT_TENANT_ID },
    });
  });

  it("shows the Client a SOW once its send reached them, and no other artifact", async () => {
    const project = await createPortalProject();
    const write = { tenantId: DEFAULT_TENANT_ID, projectId: project.id, correlationId: "c1", actorName: "agent-operator" };
    const { artifacts } = mocks.stores!;
    await artifacts.createProjectBrief({ ...write, title: "Kickoff brief", body: "Notes for the team only." });
    await artifacts.buildMVPScaffold({ ...write, title: "Starter repository", body: "Scaffold the team builds on." });
    await artifacts.generateSOW({ ...write, title: "Draft SOW", body: "Not sent to the Client yet." });
    const sent = await artifacts.generateSOW({ ...write, title: "Statement of work", body: "Five pages, one round of revisions." });
    mocks.sent.add(`${DEFAULT_TENANT_ID}:${sent.id}`);

    const html = await render(project.id);

    expect(html).toContain("Statement of work");
    expect(html).toContain("Five pages, one round of revisions.");
    for (const unsent of [
      "Kickoff brief", "Notes for the team only.",
      "Starter repository", "Scaffold the team builds on.",
      "Draft SOW", "Not sent to the Client yet.",
    ]) {
      expect(html).not.toContain(unsent);
    }
  });

  it("does not show the agency's recorded Spend", async () => {
    const project = await createPortalProject();
    await mocks.stores!.projects.recordSpend({ tenantId: DEFAULT_TENANT_ID, projectId: project.id, amount: 3456 });

    const html = await render(project.id);

    expect(html).toContain("Budget");
    expect(html).not.toMatch(/spend/i);
    expect(html).not.toContain("3456");
  });
});
