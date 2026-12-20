import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createInMemoryAgentActionLogRepository,
  type AgentActionLogRepository,
} from "@/lib/agent-action-logs/agent-action-log-repository";
import type { AuthSession } from "@/lib/auth/session-context";
import { createInMemoryClientRepository } from "./client-repository";
import { createClientService } from "./client-service";
import {
  handleCreateClient,
  handleGetClient,
  handleListClients,
} from "./clients-api";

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

const createDeps = () => {
  const actionLogs = createInMemoryAgentActionLogRepository();
  const service = createClientService(
    createInMemoryClientRepository(),
    actionLogs,
  );
  return { actionLogs, service };
};

const tenantEntries = async (actionLogs: AgentActionLogRepository) =>
  (await actionLogs.listPage({ tenantId: "tenant-default", limit: 10 })).entries;

describe("clients API handlers", () => {
  it("allows an operator to create and list clients for their tenant", async () => {
    const { service } = createDeps();

    const created = await handleCreateClient({
      session: operatorSession,
      service,
      body: { name: "Acme Co" },
    });

    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      tenantId: "tenant-default",
      name: "Acme Co",
    });

    const listed = await handleListClients({
      session: operatorSession,
      service,
    });

    expect(listed.status).toBe(200);
    if (listed.status !== 200) {
      throw new Error("expected list success");
    }
    expect(listed.body).toHaveLength(1);
    expect(listed.body[0]).toMatchObject({ name: "Acme Co" });
  });

  it("persists a new lead contact email through the API handler", async () => {
    const { service } = createDeps();

    const result = await handleCreateClient({
      session: operatorSession,
      service,
      body: { name: "Acme Co", contactEmail: " lead@acme.test " },
    });

    expect(result.status).toBe(201);
    if (result.status !== 201) {
      throw new Error("expected create success");
    }
    expect(result.body.contactEmail).toBe("lead@acme.test");

    const saved = await service.get("tenant-default", result.body.id);
    expect(saved?.contactEmail).toBe("lead@acme.test");
  });

  it("rejects an invalid lead email without creating a record", async () => {
    const { service } = createDeps();

    const result = await handleCreateClient({
      session: operatorSession,
      service,
      body: { name: "Acme Co", contactEmail: "not-an-email" },
    });

    expect(result).toEqual({
      status: 400,
      body: {
        error: "Invalid request",
        fieldErrors: { contactEmail: "Enter one email address, such as name@example.com." },
      },
    });
    expect(await service.list("tenant-default")).toHaveLength(0);
  });

  it("rejects a lead email over 320 characters without creating a record", async () => {
    const { service } = createDeps();

    const result = await handleCreateClient({
      session: operatorSession,
      service,
      body: { name: "Acme Co", contactEmail: `${"a".repeat(309)}@client.test` },
    });

    expect(result).toEqual({
      status: 400,
      body: {
        error: "Invalid request",
        fieldErrors: { contactEmail: "Enter one email address, such as name@example.com." },
      },
    });
    expect(await service.list("tenant-default")).toHaveLength(0);
  });

  it("persists a lead email of exactly 320 characters, not counting spaces around it", async () => {
    const { service } = createDeps();
    const contactEmail = `${"a".repeat(308)}@client.test`;

    const result = await handleCreateClient({
      session: operatorSession,
      service,
      body: { name: "Acme Co", contactEmail: ` ${contactEmail} ` },
    });

    expect(result).toMatchObject({ status: 201, body: { contactEmail } });
    expect(await service.list("tenant-default")).toEqual([
      expect.objectContaining({ contactEmail }),
    ]);
  });

  it("allows an operator to get a client by id", async () => {
    const { service } = createDeps();
    const created = await handleCreateClient({
      session: operatorSession,
      service,
      body: { name: "Acme Co" },
    });

    const clientId =
      created.status === 201 && created.body && "id" in created.body
        ? created.body.id
        : "";

    const result = await handleGetClient({
      session: operatorSession,
      service,
      clientId,
    });

    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({
      id: clientId,
      name: "Acme Co",
    });
  });

  it("rejects unauthenticated create/list/get", async () => {
    const { service } = createDeps();

    const created = await handleCreateClient({
      session: null,
      service,
      body: { name: "Acme Co" },
    });
    const listed = await handleListClients({ session: null, service });
    const got = await handleGetClient({
      session: null,
      service,
      clientId: "missing",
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
    const { service } = createDeps();

    const created = await handleCreateClient({
      session: clientRoleSession,
      service,
      body: { name: "Acme Co" },
    });
    const listed = await handleListClients({
      session: clientRoleSession,
      service,
    });
    const got = await handleGetClient({
      session: clientRoleSession,
      service,
      clientId: "missing",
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

  it("returns 404 when an operator requests a missing client", async () => {
    const { service } = createDeps();

    const result = await handleGetClient({
      session: operatorSession,
      service,
      clientId: "does-not-exist",
    });

    expect(result).toEqual({
      status: 404,
      body: { error: "Not found" },
    });
  });

  describe("audit entries", () => {
    it("writes a clients.create entry with the request's correlation ID", async () => {
      const { actionLogs, service } = createDeps();

      const created = await handleCreateClient({
        session: operatorSession,
        service,
        body: { name: "Acme Co", contactEmail: "lead@acme.test" },
        headers: new Headers({ "x-correlation-id": "corr-client-1" }),
      });

      if (created.status !== 201) {
        throw new Error("expected create success");
      }
      const entries = await tenantEntries(actionLogs);
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        tenantId: "tenant-default",
        agentName: "agent-operator",
        toolName: "clients.create",
        status: "success",
        correlationId: "corr-client-1",
        input: { name: "Acme Co", contactEmail: "lead@acme.test" },
        output: { id: created.body.id, name: "Acme Co" },
      });
      expect(entries[0].projectId).toBeUndefined();
    });

    it("makes up a correlation ID when the request sent none", async () => {
      const { actionLogs, service } = createDeps();

      await handleCreateClient({
        session: operatorSession,
        service,
        body: { name: "Acme Co" },
      });

      const [entry] = await tenantEntries(actionLogs);
      expect(entry.correlationId).toMatch(/^[0-9a-f-]{36}$/);
    });

    it("writes no entry when nothing was created", async () => {
      const { actionLogs, service } = createDeps();

      const invalid = await handleCreateClient({
        session: operatorSession,
        service,
        body: { name: "" },
      });
      const unauthenticated = await handleCreateClient({
        session: null,
        service,
        body: { name: "Acme Co" },
      });
      const forbidden = await handleCreateClient({
        session: clientRoleSession,
        service,
        body: { name: "Acme Co" },
      });

      expect([invalid.status, unauthenticated.status, forbidden.status]).toEqual([400, 401, 403]);
      expect(await tenantEntries(actionLogs)).toEqual([]);
    });
  });
});

describe("handleCreateClient audit entry", () => {
  const createAudited = () => {
    const actionLogs = createInMemoryAgentActionLogRepository();
    const append = vi.spyOn(actionLogs, "append");
    const service = createClientService(createInMemoryClientRepository(), actionLogs);
    return { actionLogs, append, service };
  };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(["agent-operator", "admin"])(
    "names the %s role as the actor and keeps the caller's correlation id",
    async (role) => {
      const { actionLogs, service } = createAudited();

      const created = await handleCreateClient({
        session: { user: { id: "user-1", role, tenantId: "tenant-default" } },
        service,
        body: { name: "Acme Co", contactEmail: "owner@acme.test" },
        headers: new Headers({ "x-correlation-id": "corr-from-caller" }),
      });

      if (created.status !== 201) throw new Error("Expected a created Client");
      expect(
        await actionLogs.listByCorrelationId("tenant-default", "corr-from-caller"),
      ).toEqual([
        expect.objectContaining({
          tenantId: "tenant-default",
          agentName: role,
          toolName: "clients.create",
          input: { name: "Acme Co", contactEmail: "owner@acme.test" },
          output: created.body,
          clientId: created.body.id,
        }),
      ]);
    },
  );

  it("gives a request without a correlation id a fresh one", async () => {
    const { append, service } = createAudited();

    await handleCreateClient({ session: operatorSession, service, body: { name: "Acme Co" } });

    expect(append).toHaveBeenCalledWith(
      expect.objectContaining({ correlationId: expect.stringMatching(/^[0-9a-f-]{36}$/) }),
    );
  });

  it.each([
    ["an anonymous caller", null, { name: "Acme Co" }],
    ["a Client user", clientRoleSession, { name: "Acme Co" }],
    ["an invalid body", operatorSession, { name: "" }],
  ])("writes no entry for %s", async (_who, session, body) => {
    const { append, service } = createAudited();

    const result = await handleCreateClient({ session, service, body });

    expect(result.status).not.toBe(201);
    expect(append).not.toHaveBeenCalled();
    expect(await service.list("tenant-default")).toEqual([]);
  });

  it("answers 503 and keeps no Client when the entry cannot be written", async () => {
    const { append, service } = createAudited();
    append.mockRejectedValueOnce(new Error("log store down"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const result = await handleCreateClient({
      session: operatorSession,
      service,
      body: { name: "Acme Co" },
    });

    expect(result).toEqual({
      status: 503,
      body: { error: "Nothing was saved because the audit log could not be written. Try again." },
    });
    expect(await service.list("tenant-default")).toEqual([]);
  });
});
