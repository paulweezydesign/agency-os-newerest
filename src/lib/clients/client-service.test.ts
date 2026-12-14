import { afterEach, describe, expect, it, vi } from "vitest";
import { createInMemoryAgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import { AuditEntryNotWrittenError } from "@/lib/agent-action-logs/write-entry";
import { createInMemoryClientRepository } from "./client-repository";
import { createClientService } from "./client-service";

describe("createClientService", () => {
  it("creates a client scoped to the given tenantId", async () => {
    const service = createClientService(createInMemoryClientRepository());

    const created = await service.create({
      tenantId: "tenant-a",
      name: "Acme Co",
    });

    expect(created).toMatchObject({
      tenantId: "tenant-a",
      name: "Acme Co",
      pipelineStage: "lead",
      leadScore: 0,
    });
    expect(created.id).toBeTruthy();
    expect(created.createdAt).toBeTruthy();
  });

  it("lists only clients for the requested tenant", async () => {
    const service = createClientService(createInMemoryClientRepository());

    await service.create({ tenantId: "tenant-a", name: "Acme Co" });
    await service.create({ tenantId: "tenant-b", name: "Other Org" });

    const listed = await service.list("tenant-a");

    expect(listed).toHaveLength(1);
    expect(listed[0]?.name).toBe("Acme Co");
    expect(listed[0]?.tenantId).toBe("tenant-a");
  });

  it("gets a client by id within the same tenant", async () => {
    const service = createClientService(createInMemoryClientRepository());
    const created = await service.create({
      tenantId: "tenant-a",
      name: "Acme Co",
    });

    const found = await service.get("tenant-a", created.id);

    expect(found).toEqual(created);
  });

  it("returns null when getting a client from another tenant", async () => {
    const service = createClientService(createInMemoryClientRepository());
    const created = await service.create({
      tenantId: "tenant-a",
      name: "Acme Co",
    });

    const found = await service.get("tenant-b", created.id);

    expect(found).toBeNull();
  });
});

describe("createClientService audit entries", () => {
  const operator = { actorName: "agent-operator", correlationId: "corr-client" };

  const createAudited = () => {
    const repository = createInMemoryClientRepository();
    const actionLogs = createInMemoryAgentActionLogRepository();
    const append = vi.spyOn(actionLogs, "append");
    const service = createClientService(repository, actionLogs);
    return { repository, actionLogs, append, service };
  };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("appends one clients.create entry naming the tenant, actor, input, result and Client", async () => {
    const { actionLogs, service } = createAudited();

    const created = await service.create({
      tenantId: "tenant-a",
      name: " Acme Co ",
      contactEmail: " owner@acme.test ",
      ...operator,
    });

    expect(await actionLogs.listByCorrelationId("tenant-a", "corr-client")).toEqual([
      {
        id: expect.any(String),
        tenantId: "tenant-a",
        agentName: "agent-operator",
        toolName: "clients.create",
        input: { name: "Acme Co", contactEmail: "owner@acme.test" },
        output: created,
        status: "success",
        correlationId: "corr-client",
        clientId: created.id,
        timestamp: expect.any(String),
      },
    ]);
  });

  it("appends nothing when the input is invalid", async () => {
    const { append, service } = createAudited();

    await expect(
      service.create({ tenantId: "tenant-a", name: "  ", ...operator }),
    ).rejects.toThrow();

    expect(append).not.toHaveBeenCalled();
    expect(await service.list("tenant-a")).toEqual([]);
  });

  it("appends nothing for a system write that names no actor", async () => {
    const { append, service } = createAudited();

    await service.create({ tenantId: "tenant-a", name: "Seeded Co" });

    expect(append).not.toHaveBeenCalled();
  });

  it("deletes the Client when its entry cannot be written, so a retry makes exactly one", async () => {
    const { append, service } = createAudited();
    append.mockRejectedValueOnce(new Error("log store down"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const failed = service.create({ tenantId: "tenant-a", name: "Acme Co", ...operator });

    await expect(failed).rejects.toBeInstanceOf(AuditEntryNotWrittenError);
    await expect(failed).rejects.toMatchObject({ undone: true, toolName: "clients.create" });
    expect(await service.list("tenant-a")).toEqual([]);
    expect(logged).toHaveBeenCalledWith(expect.stringContaining("was undone"));

    await service.create({ tenantId: "tenant-a", name: "Acme Co", ...operator });
    expect(await service.list("tenant-a")).toHaveLength(1);
  });

  it("says the Client was kept when it can be neither logged nor deleted", async () => {
    const { repository, append, service } = createAudited();
    append.mockRejectedValueOnce(new Error("log store down"));
    vi.spyOn(repository, "deleteByTenantAndId").mockRejectedValueOnce(new Error("store down"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);

    await expect(
      service.create({ tenantId: "tenant-a", name: "Acme Co", ...operator }),
    ).rejects.toMatchObject({ name: "AuditEntryNotWrittenError", undone: false });

    const [kept] = await service.list("tenant-a");
    expect(kept).toBeDefined();
    expect(logged).toHaveBeenCalledWith(expect.stringContaining(`${kept!.id}`));
    expect(logged).toHaveBeenCalledWith(expect.stringContaining("was kept"));
  });

  it("refuses an actor's write on a service built without an audit log, and keeps no Client", async () => {
    const service = createClientService(createInMemoryClientRepository());
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);

    await expect(
      service.create({ tenantId: "tenant-a", name: "Acme Co", ...operator }),
    ).rejects.toMatchObject({
      name: "AuditEntryNotWrittenError",
      undone: true,
      cause: expect.objectContaining({ name: "AuditLogNotConfiguredError" }),
    });

    expect(await service.list("tenant-a")).toEqual([]);
    expect(logged).toHaveBeenCalledWith(
      expect.stringContaining("AuditLogNotConfiguredError"),
    );
  });
});
