import { describe, expect, it, vi } from "vitest";
import { createInMemoryAgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import { createInMemoryClientRepository } from "@/lib/clients/client-repository";
import { createClientService } from "@/lib/clients/client-service";
import { createInMemoryBudgetAlertRepository } from "@/lib/projects/budget-alert-repository";
import { createInMemoryProjectRepository } from "@/lib/projects/project-repository";
import { createProjectService } from "@/lib/projects/project-service";
import { createInMemoryArtifactRepository } from "./artifact-repository";
import { createArtifactService } from "./artifact-service";
import { createBriefIntakeService, type BriefIntakeWriter } from "./brief-intake-service";
import { renderStructuredBrief, type StructuredBrief } from "./schemas";

const TENANT = "tenant-intake";
const structuredBrief: StructuredBrief = {
  objectives: ["Increase qualified inquiries"],
  deliverables: ["Five-page website", "Booking form"],
  constraints: ["Use the existing domain"],
  assumptions: ["The client supplies copy"],
  risks: ["Booking provider is undecided"],
  unansweredQuestions: ["What is the launch date?"],
};

const setup = async (writeBrief?: BriefIntakeWriter["writeBrief"]) => {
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
    { request: vi.fn() },
  );
  const client = await clients.create({ tenantId: TENANT, name: "Acme" });
  const project = await projects.create({
    tenantId: TENANT,
    clientId: client.id,
    name: "Acme website",
    budget: 8000,
    timelineStart: "2027-01-05",
    timelineEnd: "2027-03-01",
  });
  const writer: BriefIntakeWriter = {
    writeBrief: writeBrief ?? vi.fn(async () => ({
      title: "Acme project brief",
      body: "This body is replaced by the canonical rendering",
      structuredBrief,
    })),
  };
  const service = createBriefIntakeService(projects, artifacts, writer);
  return { artifacts, project, service, writer };
};

const input = (projectId: string) => ({
  tenantId: TENANT,
  projectId,
  source: "  Build a five-page site with booking.  ",
  correlationId: "corr-intake",
  actorName: "agent-operator",
});

describe("structured brief intake", () => {
  it("generates and persists all six sections from the operator's source", async () => {
    const { artifacts, project, service, writer } = await setup();
    const artifact = await service.generate(input(project.id));

    expect(writer.writeBrief).toHaveBeenCalledWith({
      projectName: project.name,
      description: "Build a five-page site with booking.",
      clientNotes: null,
    });
    expect(artifact).toMatchObject({
      kind: "brief",
      title: "Acme project brief",
      structuredBrief,
      body: renderStructuredBrief(structuredBrief),
    });
    expect(await artifacts.listByProject(TENANT, project.id)).toEqual([artifact]);
  });

  it("refuses empty source before looking up the project or calling the model", async () => {
    const { service, writer } = await setup();
    await expect(service.generate({ ...input("missing"), source: [" ", " "].join(String.fromCharCode(10)) })).rejects.toMatchObject({ name: "ZodError" });
    expect(writer.writeBrief).not.toHaveBeenCalled();
  });

  it("refuses an unknown project before calling the model", async () => {
    const { service, writer } = await setup();
    await expect(service.generate(input("project-missing"))).rejects.toMatchObject({ name: "ProjectNotFoundError" });
    expect(writer.writeBrief).not.toHaveBeenCalled();
  });

  it("persists nothing when generation fails", async () => {
    const { artifacts, project, service } = await setup(async () => {
      throw new Error("provider secret");
    });
    await expect(service.generate(input(project.id))).rejects.toThrow("provider secret");
    expect(await artifacts.listByProject(TENANT, project.id)).toEqual([]);
  });
});
