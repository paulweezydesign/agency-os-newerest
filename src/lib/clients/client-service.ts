import type { AgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import {
  appendWriteEntry,
  type WriteActor,
} from "@/lib/agent-action-logs/write-entry";
import type { ClientRepository } from "./client-repository";
import {
  createClientInputSchema,
  updateClientPipelineInputSchema,
  type Client,
  type UpdateClientPipelineInput,
} from "./schemas";

export class ClientNotFoundError extends Error {
  constructor(message = "Client not found for tenant") {
    super(message);
    this.name = "ClientNotFoundError";
  }
}

export type ClientService = {
  /**
   * With an actor, appends a clients.create entry; if that entry cannot be
   * written the Client is deleted again and AuditEntryNotWrittenError thrown.
   */
  create: (
    input: {
      tenantId: string;
      name: string;
      id?: string;
      contactEmail?: string;
    } & WriteActor,
  ) => Promise<Client>;
  list: (tenantId: string) => Promise<Client[]>;
  get: (tenantId: string, id: string) => Promise<Client | null>;
  updatePipeline: (
    tenantId: string,
    id: string,
    input: UpdateClientPipelineInput,
  ) => Promise<Client>;
};

export const createClientService = (
  repository: ClientRepository,
  actionLogs?: AgentActionLogRepository,
): ClientService => ({
  create: async ({ tenantId, name, id, contactEmail, ...actor }) => {
    const parsed = createClientInputSchema.parse({ name, contactEmail });
    const created = await repository.create({
      tenantId,
      name: parsed.name,
      id,
      contactEmail: parsed.contactEmail,
    });

    await appendWriteEntry(
      actionLogs,
      actor,
      {
        tenantId,
        toolName: "clients.create",
        input: parsed,
        output: created,
        clientId: created.id,
      },
      () => repository.deleteByTenantAndId(tenantId, created.id),
    );

    return created;
  },
  list: (tenantId) => repository.listByTenant(tenantId),
  get: (tenantId, id) => repository.getByTenantAndId(tenantId, id),
  updatePipeline: async (tenantId, id, input) => {
    const parsed = updateClientPipelineInputSchema.parse(input);
    const updated = await repository.updatePipeline(tenantId, id, parsed);
    if (!updated) {
      throw new ClientNotFoundError();
    }
    return updated;
  },
});
