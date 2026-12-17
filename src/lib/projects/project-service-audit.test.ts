import { afterEach, describe, expect, it, vi } from "vitest";
import { createInMemoryAgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import { AuditEntryNotWrittenError } from "@/lib/agent-action-logs/write-entry";
import { createInMemoryClientRepository } from "@/lib/clients/client-repository";
import { createClientService } from "@/lib/clients/client-service";
import { createInMemoryBudgetAlertRepository } from "./budget-alert-repository";
import { createInMemoryProjectRepository } from "./project-repository";
import { createProjectService } from "./project-service";

const TENANT = "tenant-a";
const operator = { actorName: "agent-operator", correlationId: "corr-project" };
const website = {
  name: "Website redesign",
  budget: 1000,
  timelineStart: "2026-09-01",
  timelineEnd: "2026-12-01",
};

const createWorld = async () => {
  const repository = createInMemoryProjectRepository();
  const budgetAlerts = createInMemoryBudgetAlertRepository();
  const actionLogs = createInMemoryAgentActionLogRepository();
  const append = vi.spyOn(actionLogs, "append");
  const clients = createClientService(createInMemoryClientRepository());
  const projects = createProjectService(
    repository,
    clients,
    budgetAlerts,
    undefined,
    actionLogs,
  );
  const client = await clients.create({ tenantId: TENANT, name: "Acme Co" });
  return { repository, budgetAlerts, actionLogs, append, projects, client };
};

const entries = (world: Awaited<ReturnType<typeof createWorld>>) =>
  world.actionLogs.listByCorrelationId(TENANT, "corr-project");

const quietConsole = () =>
  vi.spyOn(console, "error").mockImplementation(() => undefined);

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ProjectService.create audit entry", () => {
  it("appends one projects.create entry naming the tenant, actor, input, result, Project and Client", async () => {
    const world = await createWorld();

    const created = await world.projects.create({
      tenantId: TENANT,
      clientId: world.client.id,
      ...website,
      ...operator,
    });

    expect(await entries(world)).toEqual([
      {
        id: expect.any(String),
        tenantId: TENANT,
        agentName: "agent-operator",
        toolName: "projects.create",
        input: { clientId: world.client.id, ...website },
        output: created,
        status: "success",
        correlationId: "corr-project",
        projectId: created.id,
        clientId: world.client.id,
        timestamp: expect.any(String),
      },
    ]);
  });

  it("appends nothing when the input is invalid or the Client is in another tenant", async () => {
    const world = await createWorld();

    await expect(world.projects.create({
      tenantId: TENANT, clientId: world.client.id, ...website, budget: -1, ...operator,
    })).rejects.toThrow();
    await expect(world.projects.create({
      tenantId: "tenant-b", clientId: world.client.id, ...website, ...operator,
    })).rejects.toThrow("Client not found");

    expect(world.append).not.toHaveBeenCalled();
    expect(await world.projects.listByClient(TENANT, world.client.id)).toEqual([]);
  });

  it("deletes the Project when its entry cannot be written, so a retry makes exactly one", async () => {
    const world = await createWorld();
    world.append.mockRejectedValueOnce(new Error("log store down"));
    quietConsole();

    await expect(world.projects.create({
      tenantId: TENANT, clientId: world.client.id, ...website, ...operator,
    })).rejects.toMatchObject({ name: "AuditEntryNotWrittenError", undone: true });
    expect(await world.projects.listByClient(TENANT, world.client.id)).toEqual([]);

    await world.projects.create({
      tenantId: TENANT, clientId: world.client.id, ...website, ...operator,
    });
    expect(await world.projects.listByClient(TENANT, world.client.id)).toHaveLength(1);
    expect(await entries(world)).toHaveLength(1);
  });
});

describe("ProjectService built without an audit log", () => {
  it("refuses an actor's write and keeps no Project, but still makes system writes", async () => {
    const clients = createClientService(createInMemoryClientRepository());
    const projects = createProjectService(
      createInMemoryProjectRepository(),
      clients,
      createInMemoryBudgetAlertRepository(),
    );
    const client = await clients.create({ tenantId: TENANT, name: "Acme Co" });
    quietConsole();

    await expect(
      projects.create({ tenantId: TENANT, clientId: client.id, ...website, ...operator }),
    ).rejects.toMatchObject({
      name: "AuditEntryNotWrittenError",
      undone: true,
      toolName: "projects.create",
    });
    expect(await projects.listByClient(TENANT, client.id)).toEqual([]);

    await projects.create({ tenantId: TENANT, clientId: client.id, ...website });
    expect(await projects.listByClient(TENANT, client.id)).toHaveLength(1);
  });
});

describe("ProjectService.recordSpend audit entry", () => {
  it("appends one projects.recordSpend entry with the stored spend", async () => {
    const world = await createWorld();
    const project = await world.projects.create({
      tenantId: TENANT, clientId: world.client.id, ...website,
    });

    await world.projects.recordSpend({
      tenantId: TENANT, projectId: project.id, amount: 250, ...operator,
    });

    expect(await entries(world)).toEqual([
      expect.objectContaining({
        tenantId: TENANT,
        agentName: "agent-operator",
        toolName: "projects.recordSpend",
        input: { projectId: project.id, amount: 250 },
        output: expect.objectContaining({ id: project.id, spend: 250 }),
        status: "success",
        projectId: project.id,
        clientId: world.client.id,
      }),
    ]);
  });

  it("appends nothing for an invalid amount or a Project in another tenant", async () => {
    const world = await createWorld();
    const project = await world.projects.create({
      tenantId: TENANT, clientId: world.client.id, ...website,
    });

    await expect(world.projects.recordSpend({
      tenantId: TENANT, projectId: project.id, amount: -5, ...operator,
    })).rejects.toThrow();
    await expect(world.projects.recordSpend({
      tenantId: "tenant-b", projectId: project.id, amount: 5, ...operator,
    })).rejects.toThrow("Project not found");

    expect(world.append).not.toHaveBeenCalled();
    expect((await world.projects.get(TENANT, project.id))?.spend).toBe(0);
  });

  it("puts the spend back and raises no Budget alert when the entry cannot be written", async () => {
    const world = await createWorld();
    const project = await world.projects.create({
      tenantId: TENANT, clientId: world.client.id, ...website,
    });
    // Spend already recorded, so an undo that took back the whole total would show.
    await world.projects.recordSpend({
      tenantId: TENANT, projectId: project.id, amount: 50,
    });
    world.append.mockRejectedValueOnce(new Error("log store down"));
    quietConsole();

    await expect(world.projects.recordSpend({
      tenantId: TENANT, projectId: project.id, amount: 900, ...operator,
    })).rejects.toBeInstanceOf(AuditEntryNotWrittenError);

    expect((await world.projects.get(TENANT, project.id))?.spend).toBe(50);
    expect(await world.projects.listBudgetAlerts(TENANT, project.id)).toEqual([]);

    const retried = await world.projects.recordSpend({
      tenantId: TENANT, projectId: project.id, amount: 900, ...operator,
    });
    expect(retried.project.spend).toBe(950);
    expect(retried.alerts.map((alert) => alert.threshold)).toEqual([80]);
  });
  it("takes back only its own amount when another spend landed before its entry failed", async () => {
    const world = await createWorld();
    const project = await world.projects.create({
      tenantId: TENANT, clientId: world.client.id, ...website,
    });
    let failFirstEntry: (error: Error) => void = () => undefined;
    world.append.mockImplementationOnce(
      () => new Promise((_, reject) => { failFirstEntry = reject; }),
    );
    quietConsole();

    const first = world.projects.recordSpend({
      tenantId: TENANT, projectId: project.id, amount: 100, ...operator,
    });
    await vi.waitFor(() => expect(world.append).toHaveBeenCalledTimes(1));
    await world.projects.recordSpend({
      tenantId: TENANT, projectId: project.id, amount: 50, ...operator,
    });
    failFirstEntry(new Error("log store down"));

    await expect(first).rejects.toMatchObject({
      name: "AuditEntryNotWrittenError", undone: true,
    });
    expect((await world.projects.get(TENANT, project.id))?.spend).toBe(50);
    expect(await entries(world)).toEqual([
      expect.objectContaining({
        input: { projectId: project.id, amount: 50 },
        output: expect.objectContaining({ id: project.id, spend: 150 }),
      }),
    ]);
  });
});

describe("ProjectService.bindGithubRepo audit entry", () => {
  it("appends one projects.bindGithubRepo entry", async () => {
    const world = await createWorld();
    const project = await world.projects.create({
      tenantId: TENANT, clientId: world.client.id, ...website,
    });

    await world.projects.bindGithubRepo({
      tenantId: TENANT, projectId: project.id, githubRepo: "example-org/site", ...operator,
    });

    expect(await entries(world)).toEqual([
      expect.objectContaining({
        agentName: "agent-operator",
        toolName: "projects.bindGithubRepo",
        input: { projectId: project.id, githubRepo: "example-org/site" },
        output: expect.objectContaining({ id: project.id, githubRepo: "example-org/site" }),
        projectId: project.id,
        clientId: world.client.id,
      }),
    ]);
  });

  it("appends nothing for a repo that is not owner/name", async () => {
    const world = await createWorld();
    const project = await world.projects.create({
      tenantId: TENANT, clientId: world.client.id, ...website,
    });

    await expect(world.projects.bindGithubRepo({
      tenantId: TENANT, projectId: project.id, githubRepo: "not a repo", ...operator,
    })).rejects.toThrow();

    expect(world.append).not.toHaveBeenCalled();
  });

  it("puts the earlier binding back when the entry cannot be written", async () => {
    const world = await createWorld();
    const project = await world.projects.create({
      tenantId: TENANT, clientId: world.client.id, ...website,
    });
    world.append.mockRejectedValueOnce(new Error("log store down"));
    quietConsole();

    await expect(world.projects.bindGithubRepo({
      tenantId: TENANT, projectId: project.id, githubRepo: "example-org/site", ...operator,
    })).rejects.toMatchObject({ undone: true });

    expect((await world.projects.get(TENANT, project.id))?.githubRepo).toBeNull();
  });
});
