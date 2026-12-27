import { revalidatePath } from "next/cache";
import { ZodError } from "zod";
import { afterEach, describe, expect, it, vi } from "vitest";
import { auth } from "@/auth";
import { createInMemoryAgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import type { AuthSession } from "@/lib/auth/session-context";
import { createInMemoryClientRepository } from "@/lib/clients/client-repository";
import { createClientService } from "@/lib/clients/client-service";
import { createPolicyGateEffects } from "@/lib/policy-gates/effects";
import { createInMemoryPolicyGateRepository } from "@/lib/policy-gates/policy-gate-repository";
import { createPolicyGateService } from "@/lib/policy-gates/policy-gate-service";
import { createInMemoryArtifactRepository } from "@/lib/project-artifacts/artifact-repository";
import { createArtifactService, type ArtifactService } from "@/lib/project-artifacts/artifact-service";
import type { BriefIntakeService } from "@/lib/project-artifacts/brief-intake-service";
import { createInMemoryBudgetAlertRepository } from "@/lib/projects/budget-alert-repository";
import { createInMemoryProjectRepository } from "@/lib/projects/project-repository";
import { createProjectService, type ProjectService } from "@/lib/projects/project-service";
import { createInMemoryDepositRequestRepository } from "@/lib/stripe/deposit-request-repository";
import { createDepositService, type DepositService } from "@/lib/stripe/deposit-service";
import { createInMemoryTaskRepository } from "@/lib/tasks/task-repository";
import { createTaskService, type TaskService } from "@/lib/tasks/task-service";

const mocks = vi.hoisted(() => ({
  service: undefined as ArtifactService | undefined,
  intake: undefined as BriefIntakeService | undefined,
  projects: undefined as ProjectService | undefined,
  deposits: undefined as DepositService | undefined,
  tasks: undefined as TaskService | undefined,
}));

vi.mock("@/auth", () => ({ auth: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/project-artifacts/get-artifact-service", () => ({
  getArtifactService: async () => mocks.service!,
}));
vi.mock("@/lib/project-artifacts/get-brief-intake-service", () => ({
  getBriefIntakeService: async () => mocks.intake!,
}));
vi.mock("@/lib/projects/get-project-service", () => ({
  getProjectService: async () => mocks.projects!,
}));
vi.mock("@/lib/stripe/get-deposit-service", () => ({
  getDepositService: async () => mocks.deposits!,
}));
vi.mock("@/lib/tasks/get-task-service", () => ({
  getTaskService: async () => mocks.tasks!,
}));

import {
  bindGithubRepoAction,
  createArtifactAction,
  createTaskAction,
  generateStructuredBriefAction,
  recordProjectSpendAction,
  requestDepositAction,
  sendSowAction,
  updateStructuredBriefAction,
  updateTaskStatusAction,
} from "./actions";

const TENANT = "tenant-default";
const operator = {
  user: { id: "user-operator", role: "agent-operator", tenantId: TENANT },
} satisfies AuthSession;

const signIn = (session: AuthSession) => {
  vi.mocked(auth as unknown as () => Promise<AuthSession>).mockResolvedValue(session);
};

const noProviderCall = () => {
  throw new Error("Requesting a SOW send never calls a provider");
};

const createWorld = async (contactEmail?: string) => {
  const clientRepository = createInMemoryClientRepository();
  const projectRepository = createInMemoryProjectRepository();
  const artifactRepository = createInMemoryArtifactRepository();
  const clients = createClientService(clientRepository);
  const projects = createProjectService(projectRepository, clients, createInMemoryBudgetAlertRepository());
  const actionLogs = createInMemoryAgentActionLogRepository();
  const gates = createInMemoryPolicyGateRepository();
  const effects = createPolicyGateEffects({
    resend: noProviderCall,
    stripe: noProviderCall,
    artifacts: artifactRepository,
    projects: projectRepository,
    clients: clientRepository,
    depositRequests: createInMemoryDepositRequestRepository(),
    env: {},
  });
  const policyGates = createPolicyGateService(gates, actionLogs, effects.run, undefined,
    effects.prepare, effects.resolveRequest);
  const service = createArtifactService(artifactRepository, projects, actionLogs, policyGates);
  const client = await clients.create({ tenantId: TENANT, name: "Acme", contactEmail });
  const project = await projects.create({ tenantId: TENANT, clientId: client.id, name: "Website",
    budget: 10000, timelineStart: "2026-09-01", timelineEnd: "2026-12-01" });
  const create = (kind: "sow" | "brief") =>
    (kind === "sow" ? service.generateSOW : service.createProjectBrief)({ tenantId: TENANT,
      projectId: project.id, title: "Website SOW", body: "Scope and price", correlationId: "corr-artifact",
      actorName: "agent-operator" });
  mocks.service = service;
  mocks.deposits = createDepositService({ projects, policyGates });
  return { gates, project, create };
};

describe("sendSowAction", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("says the send is waiting for approval and refreshes both pages", async () => {
    signIn(operator);
    const { gates, project, create } = await createWorld("owner@acme.test");
    const sow = await create("sow");

    const result = await sendSowAction(project.id, sow.id);

    expect(result).toEqual({ success: "SOW queued for approval. Nothing is sent until it is approved." });
    const [gate] = await gates.listByTenant(TENANT);
    expect(gate).toMatchObject({ actionType: "sow_send", status: "pending", effectRan: false });
    expect(revalidatePath).toHaveBeenCalledWith(`/dashboard/projects/${project.id}`);
    expect(revalidatePath).toHaveBeenCalledWith("/dashboard/policy-gates");
  });

  it("returns the refusal when the Client has no contact email, and queues nothing", async () => {
    signIn(operator);
    const { gates, project, create } = await createWorld();
    const sow = await create("sow");

    const result = await sendSowAction(project.id, sow.id);

    expect(result).toEqual({ error: "The Project's Client has no contact email." });
    expect(await gates.listByTenant(TENANT)).toEqual([]);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("refuses an artifact that is not a SOW", async () => {
    signIn(operator);
    const { gates, project, create } = await createWorld("owner@acme.test");
    const brief = await create("brief");

    expect(await sendSowAction(project.id, brief.id)).toEqual({
      error: "Only SOW artifacts can be sent to a Client",
    });
    expect(await gates.listByTenant(TENANT)).toEqual([]);
  });

  it("refuses a Client", async () => {
    signIn({ user: { ...operator.user, role: "client" } });
    const { gates, project, create } = await createWorld("owner@acme.test");
    const sow = await create("sow");

    expect(await sendSowAction(project.id, sow.id)).toEqual({ error: "Forbidden" });
    expect(await gates.listByTenant(TENANT)).toEqual([]);
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});

describe("requestDepositAction", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  const amount = (value: string) => {
    const data = new FormData();
    data.set("amount", value);
    return data;
  };

  it("opens a pending Deposit gate for the amount and refreshes both pages", async () => {
    signIn(operator);
    const { gates, project } = await createWorld("owner@acme.test");

    const result = await requestDepositAction(project.id, {}, amount("4000"));

    expect(result).toEqual({
      success: "Deposit requested. Approve it in the approval queue to create the Checkout link.",
    });
    const [gate] = await gates.listByTenant(TENANT);
    expect(gate).toMatchObject({
      actionType: "invoice_or_deposit", status: "pending", effectRan: false, projectId: project.id,
      requestedBy: "user-operator",
      payload: { kind: "deposit", amount: 4000, projectId: project.id, currency: "usd" },
    });
    expect(revalidatePath).toHaveBeenCalledWith(`/dashboard/projects/${project.id}`);
    expect(revalidatePath).toHaveBeenCalledWith("/dashboard/policy-gates");
  });

  it("opens one gate when the same form submission arrives twice with its request key", async () => {
    signIn(operator);
    const { gates, project } = await createWorld("owner@acme.test");
    const submission = () => {
      const data = amount("4000");
      data.set("requestKey", "request-deposit-form-key-1");
      return data;
    };

    const first = await requestDepositAction(project.id, {}, submission());
    const again = await requestDepositAction(project.id, {}, submission());

    expect(first).toEqual(again);
    expect(first).toEqual({
      success: "Deposit requested. Approve it in the approval queue to create the Checkout link.",
    });
    expect(await gates.listByTenant(TENANT)).toHaveLength(1);
  });

  // A fraction of a cent and more than Stripe can charge are refused after the
  // handler's own check, so the one message must cover them too.
  it.each(["0", "-5", "abc", "12.345", "10000000000"])("refuses the amount %s as the field's fault, and queues nothing", async (typed) => {
    signIn(operator);
    const { gates, project } = await createWorld();

    expect(await requestDepositAction(project.id, {}, amount(typed))).toEqual({
      error: "Enter an amount in dollars and cents, from $0.01 to $9,999,999,999.99.", invalid: true,
    });
    expect(await gates.listByTenant(TENANT)).toEqual([]);
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("refuses an unknown Project", async () => {
    signIn(operator);
    const { gates } = await createWorld();

    expect(await requestDepositAction("project-missing", {}, amount("100"))).toEqual({
      error: "Project not found",
    });
    expect(await gates.listByTenant(TENANT)).toEqual([]);
  });

  it("refuses a Client", async () => {
    signIn({ user: { ...operator.user, role: "client" } });
    const { gates, project } = await createWorld();

    expect(await requestDepositAction(project.id, {}, amount("100"))).toEqual({ error: "Forbidden" });
    expect(await gates.listByTenant(TENANT)).toEqual([]);
  });
});

describe("project write actions audit entries", () => {
  const createProjectWorld = async () => {
    const actionLogs = createInMemoryAgentActionLogRepository();
    const append = vi.spyOn(actionLogs, "append");
    const clients = createClientService(createInMemoryClientRepository());
    const projects = createProjectService(createInMemoryProjectRepository(), clients,
      createInMemoryBudgetAlertRepository(), undefined, actionLogs);
    const client = await clients.create({ tenantId: TENANT, name: "Acme" });
    const project = await projects.create({ tenantId: TENANT, clientId: client.id, name: "Website",
      budget: 10000, timelineStart: "2026-09-01", timelineEnd: "2026-12-01" });
    mocks.projects = projects;
    return { append, project };
  };

  const formWith = (field: string, value: string) => {
    const data = new FormData();
    data.set(field, value);
    return data;
  };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("records spend with the operator's role and a correlation id", async () => {
    signIn(operator);
    const { append, project } = await createProjectWorld();

    expect(await recordProjectSpendAction(project.id, {}, formWith("amount", "250"))).toEqual({});

    expect(append).toHaveBeenCalledTimes(1);
    expect(append).toHaveBeenCalledWith(expect.objectContaining({
      tenantId: TENANT, agentName: "agent-operator", toolName: "projects.recordSpend",
      input: { projectId: project.id, amount: 250 }, projectId: project.id,
      correlationId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    }));
  });

  it("binds a repo with the operator's role and a correlation id", async () => {
    signIn(operator);
    const { append, project } = await createProjectWorld();

    expect(await bindGithubRepoAction(project.id, {}, formWith("githubRepo", "acme/site"))).toEqual({});

    expect(append).toHaveBeenCalledTimes(1);
    expect(append).toHaveBeenCalledWith(expect.objectContaining({
      tenantId: TENANT, agentName: "agent-operator", toolName: "projects.bindGithubRepo",
      input: { projectId: project.id, githubRepo: "acme/site" }, projectId: project.id,
      correlationId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    }));
  });

  it("shows why the spend was not recorded when the entry cannot be written", async () => {
    signIn(operator);
    const { append, project } = await createProjectWorld();
    append.mockRejectedValueOnce(new Error("log store down"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    expect(await recordProjectSpendAction(project.id, {}, formWith("amount", "250"))).toEqual({
      error: "Nothing was saved because the audit log could not be written. Try again.",
    });
    expect((await mocks.projects!.get(TENANT, project.id))?.spend).toBe(0);
  });
});

describe("Task actions when the audit entry cannot be written", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it("shows the board with what was saved, and says the entry is missing", async () => {
    signIn(operator);
    const clients = createClientService(createInMemoryClientRepository());
    const projects = createProjectService(createInMemoryProjectRepository(), clients, createInMemoryBudgetAlertRepository());
    const client = await clients.create({ tenantId: TENANT, name: "Acme" });
    const project = await projects.create({ tenantId: TENANT, clientId: client.id, name: "Website",
      budget: 10000, timelineStart: "2026-09-01", timelineEnd: "2026-12-01" });
    const actionLogs = createInMemoryAgentActionLogRepository();
    const tasks = createTaskService(createInMemoryTaskRepository(), projects, actionLogs);
    mocks.tasks = tasks;
    const draft = await tasks.create({ tenantId: TENANT, projectId: project.id, title: "Draft",
      correlationId: "corr-task", actorName: "agent-operator" });
    expect((await updateTaskStatusAction(project.id, draft.id, "in_progress"))?.error).toBeUndefined();
    vi.spyOn(actionLogs, "append").mockRejectedValue(new Error("log store down"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.mocked(revalidatePath).mockClear();
    const form = new FormData();
    form.set("title", "Wireframe");

    const created = await createTaskAction(project.id, {}, form);
    const moved = await updateTaskStatusAction(project.id, draft.id, "done");

    expect(created).toEqual({
      error: "The change was saved, but the audit log could not be written. Tell an administrator before repeating it.",
    });
    expect(moved).toEqual(created);
    expect(vi.mocked(revalidatePath).mock.calls).toEqual([
      [`/dashboard/projects/${project.id}`],
      [`/dashboard/projects/${project.id}`],
    ]);
    expect((await tasks.listByProject(TENANT, project.id)).map((task) => [task.title, task.status])).toEqual([
      ["Draft", "done"],
      ["Wireframe", "todo"],
    ]);
  });

  it("says why a move was refused, such as a Task that is no longer there", async () => {
    signIn(operator);
    const clients = createClientService(createInMemoryClientRepository());
    const projects = createProjectService(createInMemoryProjectRepository(), clients, createInMemoryBudgetAlertRepository());
    const client = await clients.create({ tenantId: TENANT, name: "Acme" });
    const project = await projects.create({ tenantId: TENANT, clientId: client.id, name: "Website",
      budget: 10000, timelineStart: "2026-09-01", timelineEnd: "2026-12-01" });
    mocks.tasks = createTaskService(createInMemoryTaskRepository(), projects, createInMemoryAgentActionLogRepository());

    expect(await updateTaskStatusAction(project.id, "task-gone", "done")).toEqual({ error: "Not found" });
    expect(vi.mocked(revalidatePath)).toHaveBeenCalledWith(`/dashboard/projects/${project.id}`);
  });
});

describe("structured brief actions", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it("generates from the submitted source within the session tenant", async () => {
    signIn(operator);
    const generate = vi.fn(async () => ({
      id: "brief-generated",
      tenantId: TENANT,
      projectId: "project-1",
      kind: "brief" as const,
      title: "Generated brief",
      body: "Objectives",
      createdAt: new Date().toISOString(),
    }));
    mocks.intake = { generate };
    const data = new FormData();
    data.set("source", "Build a five-page website");

    const result = await generateStructuredBriefAction("project-1", {}, data);

    expect(result).toEqual({ success: "Structured brief generated. Review and edit it below." });
    expect(generate).toHaveBeenCalledWith({
      tenantId: TENANT,
      projectId: "project-1",
      source: "Build a five-page website",
      correlationId: expect.any(String),
      actorName: "agent-operator",
    });
    expect(revalidatePath).toHaveBeenCalledWith("/dashboard/projects/project-1");
  });

  it("keeps provider details out of a generation failure", async () => {
    signIn(operator);
    mocks.intake = {
      generate: vi.fn(async () => { throw new Error("provider-secret"); }),
    };
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const data = new FormData();
    data.set("source", "Build a website");

    const result = await generateStructuredBriefAction("project-1", {}, data);

    expect(result.error).toBe("The brief could not be generated. Your source text is still here. Try again.");
    expect(JSON.stringify(result)).not.toContain("provider-secret");
    expect(JSON.stringify(logged.mock.calls)).not.toContain("provider-secret");
  });

  it("treats generated-output validation as a generation failure", async () => {
    signIn(operator);
    mocks.intake = {
      generate: vi.fn(async () => {
        throw new ZodError([{ code: "custom", path: ["title"], message: "Enter a title.", input: "" }]);
      }),
    };
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const data = new FormData();
    data.set("source", "Build a website");

    const result = await generateStructuredBriefAction("project-1", {}, data);

    expect(result.error).toBe("The brief could not be generated. Your source text is still here. Try again.");
    expect(result.fieldErrors).toBeUndefined();
  });

  it("saves edited sections and the derived body", async () => {
    signIn(operator);
    const { project } = await createWorld();
    const structuredBrief = {
      objectives: ["Launch"],
      deliverables: ["Website"],
      constraints: ["Existing domain"],
      assumptions: ["Copy supplied"],
      risks: ["Access pending"],
      unansweredQuestions: ["Launch date?"],
    };
    const brief = await mocks.service!.createProjectBrief({
      tenantId: TENANT,
      projectId: project.id,
      title: "Brief",
      body: "Initial",
      structuredBrief,
      correlationId: "corr-editor-setup",
      actorName: "agent-operator",
    });
    const data = new FormData();
    data.set("title", "Reviewed brief");
    data.set("objectives", "Launch\nIncrease inquiries");
    data.set("deliverables", "Website\nBooking form");
    data.set("constraints", "Existing domain");
    data.set("assumptions", "Copy supplied");
    data.set("risks", "Access pending");
    data.set("unansweredQuestions", "Who approves?");

    const result = await updateStructuredBriefAction(project.id, brief.id, {}, data);

    expect(result).toEqual({ success: "Brief saved." });
    const [stored] = await mocks.service!.listByProject(TENANT, project.id);
    expect(stored).toMatchObject({
      title: "Reviewed brief",
      structuredBrief: {
        ...structuredBrief,
        objectives: ["Launch", "Increase inquiries"],
        deliverables: ["Website", "Booking form"],
        unansweredQuestions: ["Who approves?"],
      },
    });
    expect(stored?.body).toContain("Objectives\n- Launch\n- Increase inquiries");
  });
});

describe("createArtifactAction", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it("shows the stored artifact when its audit entry cannot be written", async () => {
    signIn(operator);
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
      throw Object.assign(new Error("connect to db-host:27017 failed"), { name: "MongoNetworkError" });
    });
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const form = new FormData();
    form.set("kind", "brief");
    form.set("title", "Kickoff brief");
    form.set("body", "Goals and constraints");

    const result = await createArtifactAction(project.id, {}, form);

    // The form's success state: the Project page refreshes and lists the one brief.
    expect(result).toEqual({});
    expect(revalidatePath).toHaveBeenCalledWith(`/dashboard/projects/${project.id}`);
    const stored = await service.listByProject(TENANT, project.id);
    expect(stored).toEqual([expect.objectContaining({ kind: "brief", title: "Kickoff brief" })]);
    expect((await actionLogs.listPage({ tenantId: TENANT, limit: 10 })).entries).toEqual([]);
    expect(logged.mock.calls.flat().join(" ")).toBe(
      `[project-artifacts] artifact ${stored[0]!.id} is stored, but the createProjectBrief entry failed: MongoNetworkError`);
  });
});
