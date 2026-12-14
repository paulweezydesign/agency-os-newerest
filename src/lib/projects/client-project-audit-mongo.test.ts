import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getAgentActionLogModel } from "@/lib/agent-action-logs/agent-action-log-model";
import { getClientModel } from "@/lib/clients/client-model";
import { getClientService } from "@/lib/clients/get-client-service";
import { createMongooseClientRepository } from "@/lib/clients/mongoose-client-repository";
import { getProjectService } from "./get-project-service";
import { createMongooseProjectRepository } from "./mongoose-project-repository";
import { getProjectModel } from "./project-model";

const uri = process.env.MONGODB_TEST_URI;
// Explicit opt-in; never connect to a production or remote database from this suite.
const enabled = !!uri && /^mongodb:\/\/(127\.0\.0\.1|localhost):\d+\/[^?]*test[^?]*(\?|$)/.test(uri);
const tenantId = `client-project-audit-test-${randomUUID()}`;

describe.skipIf(!enabled)("Client and Project audit entries in MongoDB (opt-in)", () => {
  beforeAll(async () => {
    // The real service factories connect through MONGODB_URI.
    vi.stubEnv("MONGODB_URI", uri!);
    await mongoose.connect(uri!);
  });

  afterAll(async () => {
    await Promise.all([
      getAgentActionLogModel().deleteMany({ tenantId }),
      getProjectModel().deleteMany({ tenantId }),
      getClientModel().deleteMany({ tenantId }),
    ]);
    vi.unstubAllEnvs();
    await mongoose.disconnect();
  });

  it("stores one entry for a Client and one for a Project created through the real services", async () => {
    const correlationId = randomUUID();
    const actor = { actorName: "agent-operator", correlationId };

    const client = await (await getClientService()).create({
      tenantId, name: "Synthetic Client", contactEmail: "owner@client.test", ...actor,
    });
    const project = await (await getProjectService()).create({
      tenantId, clientId: client.id, name: "Synthetic Project", budget: 1000,
      timelineStart: "2026-09-01", timelineEnd: "2026-12-01", ...actor,
    });

    const stored = await mongoose.connection.collection("agentactionlogs")
      .find({ tenantId, correlationId }).sort({ timestamp: 1 }).toArray();
    expect(stored).toHaveLength(2);
    expect(stored[0]).toMatchObject({
      agentName: "agent-operator",
      toolName: "clients.create",
      status: "success",
      clientId: client.id,
      input: { name: "Synthetic Client", contactEmail: "owner@client.test" },
      output: { id: client.id, name: "Synthetic Client" },
    });
    expect(stored[1]).toMatchObject({
      agentName: "agent-operator",
      toolName: "projects.create",
      status: "success",
      clientId: client.id,
      projectId: project.id,
      input: { clientId: client.id, name: "Synthetic Project", budget: 1000 },
      output: { id: project.id, clientId: client.id },
    });
  });

  it("deletes a Client or Project only within its tenant, and clears a repo binding", async () => {
    const clients = createMongooseClientRepository();
    const projects = createMongooseProjectRepository();
    const client = await clients.create({ tenantId, name: "Undo Client" });
    const project = await projects.create({ tenantId, clientId: client.id, name: "Undo Project",
      budget: 1, timelineStart: "2026-09-01", timelineEnd: "2026-12-01" });

    await projects.updateGithubRepoByTenantAndId(tenantId, project.id, "example-org/site");
    expect((await projects.updateGithubRepoByTenantAndId(tenantId, project.id, null))?.githubRepo).toBeNull();

    expect(await projects.deleteByTenantAndId("other-tenant", project.id)).toBe(false);
    expect(await clients.deleteByTenantAndId("other-tenant", client.id)).toBe(false);
    expect(await projects.deleteByTenantAndId(tenantId, project.id)).toBe(true);
    expect(await clients.deleteByTenantAndId(tenantId, client.id)).toBe(true);
    expect(await projects.getByTenantAndId(tenantId, project.id)).toBeNull();
    expect(await clients.getByTenantAndId(tenantId, client.id)).toBeNull();
  });
});
