import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { auth } from "@/auth";
import { DEFAULT_TENANT_ID, SEED_CLIENT_ID } from "@/lib/auth/seed-users";
import { createInMemoryClientRepository } from "@/lib/clients/client-repository";
import { createClientService } from "@/lib/clients/client-service";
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
  return { clients, projects };
};

const mocks = vi.hoisted(() => ({
  stores: undefined as ReturnType<typeof createStores> | undefined,
}));

vi.mock("@/auth", () => ({ auth: vi.fn() }));
vi.mock("next/navigation", () => ({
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

import PortalHomePage from "./page";

describe("portal Project list", () => {
  it("does not show a Project's recorded Spend", async () => {
    const { clients, projects } = (mocks.stores = createStores());
    vi.mocked(auth as unknown as () => Promise<unknown>).mockResolvedValue({
      user: { id: "user-client", role: "client", tenantId: DEFAULT_TENANT_ID },
    });
    await clients.create({ tenantId: DEFAULT_TENANT_ID, id: SEED_CLIENT_ID, name: "Acme Co" });
    const project = await projects.create({
      tenantId: DEFAULT_TENANT_ID,
      clientId: SEED_CLIENT_ID,
      name: "Website rebuild",
      budget: 12000,
      timelineStart: "2026-01-05",
      timelineEnd: "2026-03-27",
    });
    await projects.recordSpend({ tenantId: DEFAULT_TENANT_ID, projectId: project.id, amount: 3456 });

    const html = renderToStaticMarkup(await PortalHomePage());

    expect(html).toContain("Website rebuild");
    expect(html).toContain("Budget");
    expect(html).not.toMatch(/spend/i);
    expect(html).not.toContain("3456");
  });
});
