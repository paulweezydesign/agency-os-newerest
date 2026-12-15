import { afterEach, describe, expect, it, vi } from "vitest";
import { createInMemoryAgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import type { AuthSession } from "@/lib/auth/session-context";
import { createInMemoryClientRepository } from "@/lib/clients/client-repository";
import { createClientService } from "@/lib/clients/client-service";
import { createInMemoryBudgetAlertRepository } from "./budget-alert-repository";
import { createInMemoryProjectRepository } from "./project-repository";
import { createProjectService } from "./project-service";
import {
  handleBindGithubRepo,
  handleCreateProject,
  handleGetProject,
  handleListProjectsForClient,
  handleRecordProjectSpend,
} from "./projects-api";

const operatorSession: AuthSession = {
  user: {
    id: "user-operator",
    role: "agent-operator",
    tenantId: "tenant-default",
  },
};

const clientRoleSession: AuthSession = {
  user: {
    id: "user-client",
    role: "client",
    tenantId: "tenant-default",
  },
};

const createDeps = async () => {
  const actionLogs = createInMemoryAgentActionLogRepository();
  const clients = createClientService(createInMemoryClientRepository());
  const projects = createProjectService(
    createInMemoryProjectRepository(),
    clients,
    createInMemoryBudgetAlertRepository(),
    undefined,
    actionLogs,
  );
  const client = await clients.create({
    tenantId: "tenant-default",
    name: "Acme Co",
  });

  return { actionLogs, clients, projects, client };
};

const projectBody = {
  name: "Website redesign",
  budget: 25000,
  timelineStart: "2026-09-01",
  timelineEnd: "2026-12-01",
};

describe("projects API handlers", () => {
  it("allows an operator to create and list projects under a client", async () => {
    const { projects, client } = await createDeps();

    const created = await handleCreateProject({
      session: operatorSession,
      service: projects,
      clientId: client.id,
      body: projectBody,
    });

    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      tenantId: "tenant-default",
      clientId: client.id,
      name: "Website redesign",
      budget: 25000,
    });

    const listed = await handleListProjectsForClient({
      session: operatorSession,
      service: projects,
      clientId: client.id,
    });

    expect(listed.status).toBe(200);
    if (listed.status !== 200) {
      throw new Error("expected list success");
    }
    expect(listed.body).toHaveLength(1);
    expect(listed.body[0]).toMatchObject({ name: "Website redesign" });
  });

  it("allows an operator to get a project by id", async () => {
    const { projects, client } = await createDeps();
    const created = await handleCreateProject({
      session: operatorSession,
      service: projects,
      clientId: client.id,
      body: projectBody,
    });

    const projectId =
      created.status === 201 && "id" in created.body ? created.body.id : "";

    const result = await handleGetProject({
      session: operatorSession,
      service: projects,
      projectId,
    });

    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      id: projectId,
      clientId: client.id,
      name: "Website redesign",
    });
  });

  it("rejects unauthenticated create/list/get", async () => {
    const { projects, client } = await createDeps();

    const created = await handleCreateProject({
      session: null,
      service: projects,
      clientId: client.id,
      body: projectBody,
    });
    const listed = await handleListProjectsForClient({
      session: null,
      service: projects,
      clientId: client.id,
    });
    const got = await handleGetProject({
      session: null,
      service: projects,
      projectId: "missing",
    });

    expect(created).toEqual({
      status: 401,
      body: { error: "Unauthorized" },
    });
    expect(listed).toEqual({
      status: 401,
      body: { error: "Unauthorized" },
    });
    expect(got).toEqual({
      status: 401,
      body: { error: "Unauthorized" },
    });
  });

  it("rejects client-role access to create/list/get", async () => {
    const { projects, client } = await createDeps();

    const created = await handleCreateProject({
      session: clientRoleSession,
      service: projects,
      clientId: client.id,
      body: projectBody,
    });
    const listed = await handleListProjectsForClient({
      session: clientRoleSession,
      service: projects,
      clientId: client.id,
    });
    const got = await handleGetProject({
      session: clientRoleSession,
      service: projects,
      projectId: "missing",
    });

    expect(created).toEqual({
      status: 403,
      body: { error: "Forbidden" },
    });
    expect(listed).toEqual({
      status: 403,
      body: { error: "Forbidden" },
    });
    expect(got).toEqual({
      status: 403,
      body: { error: "Forbidden" },
    });
  });

  it("returns 404 when creating under a missing client", async () => {
    const { projects } = await createDeps();

    const result = await handleCreateProject({
      session: operatorSession,
      service: projects,
      clientId: "missing-client",
      body: projectBody,
    });

    expect(result).toEqual({
      status: 404,
      body: { error: "Client not found" },
    });
  });

  it("returns 404 when an operator requests a missing project", async () => {
    const { projects } = await createDeps();

    const result = await handleGetProject({
      session: operatorSession,
      service: projects,
      projectId: "does-not-exist",
    });

    expect(result).toEqual({
      status: 404,
      body: { error: "Not found" },
    });
  });

  it("binds a GitHub repo for an operator", async () => {
    const { projects, client } = await createDeps();
    const created = await handleCreateProject({
      session: operatorSession,
      service: projects,
      clientId: client.id,
      body: projectBody,
    });

    expect(created.status).toBe(201);
    if (created.status !== 201) {
      return;
    }

    const result = await handleBindGithubRepo({
      session: operatorSession,
      service: projects,
      projectId: created.body.id,
      body: { githubRepo: "acme/website" },
    });

    expect(result).toMatchObject({
      status: 200,
      body: { githubRepo: "acme/website" },
    });
  });

  describe("audit entries", () => {
    it("writes a projects.create entry tied to the new Project", async () => {
      const { actionLogs, projects, client } = await createDeps();

      const created = await handleCreateProject({
        session: operatorSession,
        service: projects,
        clientId: client.id,
        body: projectBody,
        headers: new Headers({ "x-correlation-id": "corr-project-1" }),
      });

      if (created.status !== 201) {
        throw new Error("expected create success");
      }
      const entries = await actionLogs.listByCorrelationId("tenant-default", "corr-project-1");
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        tenantId: "tenant-default",
        agentName: "agent-operator",
        toolName: "projects.create",
        status: "success",
        projectId: created.body.id,
        input: { clientId: client.id, name: "Website redesign", budget: 25000 },
        output: { id: created.body.id, clientId: client.id, name: "Website redesign" },
      });
    });

    it("writes no entry when the Client is missing or the body is invalid", async () => {
      const { actionLogs, projects, client } = await createDeps();

      const missing = await handleCreateProject({
        session: operatorSession,
        service: projects,
        clientId: "missing-client",
        body: projectBody,
      });
      const invalid = await handleCreateProject({
        session: operatorSession,
        service: projects,
        clientId: client.id,
        body: { ...projectBody, name: "" },
      });

      expect([missing.status, invalid.status]).toEqual([404, 400]);
      expect(
        (await actionLogs.listPage({ tenantId: "tenant-default", limit: 10 })).entries,
      ).toEqual([]);
    });
  });
});

describe("project write handlers audit entries", () => {
  const createAudited = async () => {
    const actionLogs = createInMemoryAgentActionLogRepository();
    const append = vi.spyOn(actionLogs, "append");
    const clients = createClientService(createInMemoryClientRepository());
    const projects = createProjectService(
      createInMemoryProjectRepository(),
      clients,
      createInMemoryBudgetAlertRepository(),
      undefined,
      actionLogs,
    );
    const client = await clients.create({ tenantId: "tenant-default", name: "Acme Co" });
    const project = await projects.create({
      tenantId: "tenant-default",
      clientId: client.id,
      ...projectBody,
    });
    return { actionLogs, append, projects, client, project };
  };

  const correlated = (id: string) => new Headers({ "x-correlation-id": id });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("passes the operator's role and the caller's correlation id to every write", async () => {
    const { actionLogs, projects, client, project } = await createAudited();

    const created = await handleCreateProject({
      session: operatorSession, service: projects, clientId: client.id,
      body: projectBody, headers: correlated("corr-create"),
    });
    await handleRecordProjectSpend({
      session: operatorSession, service: projects, projectId: project.id,
      body: { amount: "120" }, headers: correlated("corr-spend"),
    });
    await handleBindGithubRepo({
      session: operatorSession, service: projects, projectId: project.id,
      body: { githubRepo: "acme/website" }, headers: correlated("corr-bind"),
    });

    if (created.status !== 201) throw new Error("Expected a created Project");
    const logged = async (correlationId: string) =>
      actionLogs.listByCorrelationId("tenant-default", correlationId);
    expect(await logged("corr-create")).toEqual([expect.objectContaining({
      agentName: "agent-operator", toolName: "projects.create",
      input: { clientId: client.id, ...projectBody },
      projectId: created.body.id, clientId: client.id,
    })]);
    expect(await logged("corr-spend")).toEqual([expect.objectContaining({
      agentName: "agent-operator", toolName: "projects.recordSpend",
      input: { projectId: project.id, amount: 120 }, projectId: project.id,
    })]);
    expect(await logged("corr-bind")).toEqual([expect.objectContaining({
      agentName: "agent-operator", toolName: "projects.bindGithubRepo",
      input: { projectId: project.id, githubRepo: "acme/website" }, projectId: project.id,
    })]);
  });

  it.each([
    ["an anonymous caller", null],
    ["a Client user", clientRoleSession],
  ])("writes no entry for %s", async (_who, session) => {
    const { append, projects, client, project } = await createAudited();

    await handleCreateProject({ session, service: projects, clientId: client.id, body: projectBody });
    await handleRecordProjectSpend({ session, service: projects, projectId: project.id, body: { amount: 5 } });
    await handleBindGithubRepo({ session, service: projects, projectId: project.id, body: { githubRepo: "acme/site" } });

    expect(append).not.toHaveBeenCalled();
  });

  it("writes no entry for an invalid body or a Project in another tenant", async () => {
    const { append, projects, client, project } = await createAudited();
    const otherTenant: AuthSession = {
      user: { id: "user-other", role: "admin", tenantId: "tenant-other" },
    };

    await handleCreateProject({ session: operatorSession, service: projects, clientId: client.id, body: { name: "" } });
    await handleRecordProjectSpend({ session: operatorSession, service: projects, projectId: project.id, body: { amount: 0 } });
    await handleBindGithubRepo({ session: operatorSession, service: projects, projectId: project.id, body: { githubRepo: "x" } });
    await handleCreateProject({ session: otherTenant, service: projects, clientId: client.id, body: projectBody });
    await handleRecordProjectSpend({ session: otherTenant, service: projects, projectId: project.id, body: { amount: 5 } });

    expect(append).not.toHaveBeenCalled();
  });

  it("answers 503 and stores nothing when the entry cannot be written", async () => {
    const { append, projects, client, project } = await createAudited();
    append.mockRejectedValue(new Error("log store down"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const refused = {
      status: 503,
      body: { error: "Nothing was saved because the audit log could not be written. Try again." },
    };

    expect(await handleCreateProject({
      session: operatorSession, service: projects, clientId: client.id, body: projectBody,
    })).toEqual(refused);
    expect(await handleRecordProjectSpend({
      session: operatorSession, service: projects, projectId: project.id, body: { amount: 5 },
    })).toEqual(refused);
    expect(await handleBindGithubRepo({
      session: operatorSession, service: projects, projectId: project.id, body: { githubRepo: "acme/site" },
    })).toEqual(refused);

    expect(await projects.listByClient("tenant-default", client.id)).toEqual([project]);
    expect(await projects.get("tenant-default", project.id)).toMatchObject({ spend: 0, githubRepo: null });
  });
});
