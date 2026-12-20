import { afterEach, describe, expect, it, vi } from "vitest";
import { auth } from "@/auth";
import { createInMemoryAgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import type { AuthSession } from "@/lib/auth/session-context";
import { createInMemoryClientRepository } from "@/lib/clients/client-repository";
import { createClientService } from "@/lib/clients/client-service";
import { createInMemoryArtifactRepository } from "@/lib/project-artifacts/artifact-repository";
import { createArtifactService, type ArtifactService } from "@/lib/project-artifacts/artifact-service";
import { createInMemoryBudgetAlertRepository } from "@/lib/projects/budget-alert-repository";
import { createInMemoryProjectRepository } from "@/lib/projects/project-repository";
import { createProjectService } from "@/lib/projects/project-service";

const mocks = vi.hoisted(() => ({ service: undefined as ArtifactService | undefined }));

vi.mock("@/auth", () => ({ auth: vi.fn() }));
vi.mock("@/lib/project-artifacts/get-artifact-service", () => ({
  getArtifactService: async () => mocks.service!,
}));

import { POST } from "./route";

const TENANT = "tenant-default";
const operator = {
  user: { id: "user-operator", role: "agent-operator", tenantId: TENANT },
} satisfies AuthSession;

describe("POST /api/projects/:projectId/artifacts", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("answers 201 with the stored artifact when its audit entry cannot be written", async () => {
    vi.mocked(auth as unknown as () => Promise<AuthSession>).mockResolvedValue(operator);
    const clients = createClientService(createInMemoryClientRepository());
    const projects = createProjectService(createInMemoryProjectRepository(), clients, createInMemoryBudgetAlertRepository());
    const client = await clients.create({ tenantId: TENANT, name: "Acme" });
    const project = await projects.create({ tenantId: TENANT, clientId: client.id, name: "Website",
      budget: 10000, timelineStart: "2026-09-01", timelineEnd: "2026-12-01" });
    const actionLogs = createInMemoryAgentActionLogRepository();
    const service = createArtifactService(createInMemoryArtifactRepository(), projects, actionLogs, { request: vi.fn() });
    mocks.service = service;
    const append = actionLogs.append.bind(actionLogs);
    vi.spyOn(actionLogs, "append").mockImplementation(async (entry) => {
      if (entry.status !== "success") return append(entry);
      await new Promise((resolve) => setTimeout(resolve, 0));
      // The server's own refusal, as a collection validator answers: the entry is
      // guarded whatever failed, not only a lost connection.
      throw Object.assign(new Error("Document failed validation"), { name: "MongoServerError" });
    });
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const response = await POST(new Request(`http://localhost/api/projects/${project.id}/artifacts`, {
      method: "POST",
      body: JSON.stringify({ kind: "sow", title: "Website SOW", body: "Scope and price" }),
    }), { params: Promise.resolve({ projectId: project.id }) });

    // A 201 leaves the operator nothing to retry, so the Project keeps one SOW.
    const stored = await service.listByProject(TENANT, project.id);
    expect(stored).toEqual([expect.objectContaining({ kind: "sow", title: "Website SOW", body: "Scope and price" })]);
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual(stored[0]);
    expect((await actionLogs.listPage({ tenantId: TENANT, limit: 10 })).entries).toEqual([]);
    expect(logged.mock.calls.flat().join(" ")).toBe(
      `[project-artifacts] artifact ${stored[0]!.id} is stored, but the generateSOW entry failed: MongoServerError`);
  });
});
