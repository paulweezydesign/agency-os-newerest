import { afterEach, describe, expect, it, vi } from "vitest";
import { auth } from "@/auth";
import { createInMemoryAgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import type { AuthSession } from "@/lib/auth/session-context";
import { createInMemoryClientRepository } from "@/lib/clients/client-repository";
import { createClientService } from "@/lib/clients/client-service";
import { createInMemoryBudgetAlertRepository } from "@/lib/projects/budget-alert-repository";
import { createInMemoryProjectRepository } from "@/lib/projects/project-repository";
import { createProjectService, type ProjectService } from "@/lib/projects/project-service";

const world = vi.hoisted(() => ({
  service: undefined as ProjectService | undefined,
}));

vi.mock("@/auth", () => ({ auth: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/projects/get-project-service", () => ({
  getProjectService: async () => world.service!,
}));

import { createProjectAction } from "./actions";

const signIn = (role: string) => {
  const session: AuthSession = { user: { id: "user-1", role, tenantId: "tenant-default" } };
  vi.mocked(auth as unknown as () => Promise<AuthSession>).mockResolvedValue(session);
};

const form = () => {
  const data = new FormData();
  data.set("name", "Website");
  data.set("budget", "1000");
  data.set("timelineStart", "2026-09-01");
  data.set("timelineEnd", "2026-12-01");
  return data;
};

const createWorld = async () => {
  const actionLogs = createInMemoryAgentActionLogRepository();
  const append = vi.spyOn(actionLogs, "append");
  const clients = createClientService(createInMemoryClientRepository());
  world.service = createProjectService(
    createInMemoryProjectRepository(),
    clients,
    createInMemoryBudgetAlertRepository(),
    undefined,
    actionLogs,
  );
  const client = await clients.create({ tenantId: "tenant-default", name: "Acme Co" });
  return { append, client };
};

describe("createProjectAction", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(["agent-operator", "admin"])(
    "writes one projects.create entry naming the %s and a correlation id",
    async (role) => {
      signIn(role);
      const { append, client } = await createWorld();

      await createProjectAction(client.id, {}, form());

      expect(append).toHaveBeenCalledTimes(1);
      expect(append).toHaveBeenCalledWith(expect.objectContaining({
        tenantId: "tenant-default",
        agentName: role,
        toolName: "projects.create",
        input: {
          clientId: client.id,
          name: "Website",
          budget: 1000,
          timelineStart: "2026-09-01",
          timelineEnd: "2026-12-01",
        },
        correlationId: expect.stringMatching(/^[0-9a-f-]{36}$/),
        clientId: client.id,
        projectId: expect.any(String),
      }));
    },
  );

  it("shows why nothing was saved when the entry cannot be written", async () => {
    signIn("agent-operator");
    const { append, client } = await createWorld();
    append.mockRejectedValueOnce(new Error("log store down"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const state = await createProjectAction(client.id, {}, form());

    expect(state).toEqual({
      error: "Nothing was saved because the audit log could not be written. Try again.",
    });
    expect(await world.service!.listByClient("tenant-default", client.id)).toEqual([]);
  });
});
