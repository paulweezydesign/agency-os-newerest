import { beforeEach, describe, expect, it, vi } from "vitest";
import { auth } from "@/auth";
import {
  createInMemoryAgentActionLogRepository,
  type AgentActionLogRepository,
} from "@/lib/agent-action-logs/agent-action-log-repository";
import type { AgentActionLog } from "@/lib/agent-action-logs/schemas";
import type { AuthSession } from "@/lib/auth/session-context";
import { createInMemoryClientRepository } from "@/lib/clients/client-repository";
import { createClientService, type ClientService } from "@/lib/clients/client-service";
import { createInMemoryBudgetAlertRepository } from "@/lib/projects/budget-alert-repository";
import { createInMemoryProjectRepository } from "@/lib/projects/project-repository";
import { createProjectService, type ProjectService } from "@/lib/projects/project-service";

/**
 * Each operator write to a Client or Project leaves exactly one audit entry,
 * whether it arrives through its API route or its Server Action. A refused or
 * failed write leaves none, and a write whose entry cannot be stored is undone.
 */
const world = vi.hoisted(() => ({
  appended: [] as AgentActionLog[],
  failAppend: false,
  actionLogs: undefined as AgentActionLogRepository | undefined,
  clients: undefined as ClientService | undefined,
  projects: undefined as ProjectService | undefined,
}));

vi.mock("@/auth", () => ({ auth: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn(() => {
    throw new Error("NEXT_REDIRECT");
  }),
}));
// Every way to the audit log leads to the one log counted here, so an entry
// written beside the service's would be counted too.
vi.mock("@/lib/agent-action-logs/get-agent-action-log-repository", () => ({
  getAgentActionLogRepository: async () => world.actionLogs!,
}));
vi.mock("@/lib/agent-action-logs/mongoose-agent-action-log-repository", () => ({
  createMongooseAgentActionLogRepository: () => world.actionLogs!,
}));
vi.mock("@/lib/clients/get-client-service", () => ({ getClientService: async () => world.clients! }));
vi.mock("@/lib/projects/get-project-service", () => ({ getProjectService: async () => world.projects! }));

import * as clientsRoute from "@/app/api/clients/route";
import * as clientProjectsRoute from "@/app/api/clients/[clientId]/projects/route";
import * as githubRoute from "@/app/api/projects/[projectId]/github/route";
import * as spendRoute from "@/app/api/projects/[projectId]/spend/route";
import { createClientAction } from "./clients/actions";
import { createProjectAction } from "./clients/[clientId]/actions";
import { bindGithubRepoAction, recordProjectSpendAction } from "./projects/[projectId]/actions";

const TENANT = "tenant-synthetic";
const OTHER_TENANT = "tenant-other";

type Ids = { clientId: string; projectId: string };
type Body = Record<string, unknown>;

const session = (role: string, tenantId = TENANT): AuthSession => ({
  user: { id: "synthetic-user", role, tenantId },
});
const setSession = (value: AuthSession | null) => vi.mocked(auth).mockResolvedValue(value as never);

const setUp = async (): Promise<Ids> => {
  const inner = createInMemoryAgentActionLogRepository();
  world.appended = [];
  world.failAppend = false;
  world.actionLogs = {
    ...inner,
    append: async (input) => {
      if (world.failAppend) throw new Error("synthetic audit outage");
      const entry = await inner.append(input);
      world.appended.push(entry);
      return entry;
    },
  };
  world.clients = createClientService(createInMemoryClientRepository(), world.actionLogs);
  world.projects = createProjectService(createInMemoryProjectRepository(), world.clients,
    createInMemoryBudgetAlertRepository(), undefined, world.actionLogs);
  const client = await world.clients.create({ tenantId: TENANT, name: "Acme", contactEmail: "lead@acme.test" });
  const project = await world.projects.create({ tenantId: TENANT, clientId: client.id, name: "Website",
    budget: 1000, timelineStart: "2026-09-01", timelineEnd: "2026-12-01" });
  return { clientId: client.id, projectId: project.id };
};

const post = (correlationId: string, body: Body) => new Request("http://localhost/api/test", {
  method: "POST",
  headers: { "content-type": "application/json", "x-correlation-id": correlationId },
  body: JSON.stringify(body),
});
const params = (values: Record<string, string>) => ({ params: Promise.resolve(values) }) as never;

const formOf = (body: Body) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(body)) data.set(name, String(value));
  return data;
};

/** Runs an action as a form submit; a redirect counts as success. */
const submit = async (run: () => Promise<{ error?: string }>) => {
  try {
    const { error } = await run();
    return { ok: error === undefined, error };
  } catch (error) {
    if (error instanceof Error && error.message === "NEXT_REDIRECT") return { ok: true, error: undefined };
    throw error;
  }
};

type Write = {
  toolName: string;
  valid: Body;
  invalid: Body;
  route: (ids: Ids, correlationId: string, body: Body) => Promise<Response>;
  action: (ids: Ids, body: Body) => Promise<{ error?: string }>;
  /** Ids that name no record of the session's tenant. */
  missing: (ids: Ids) => Ids;
  /** What the store holds for this write, to see that an undone write left nothing. */
  stored: (ids: Ids) => Promise<unknown>;
};

const projectState = async (ids: Ids) => {
  const project = await world.projects!.get(TENANT, ids.projectId);
  return { spend: project?.spend, githubRepo: project?.githubRepo ?? null };
};

const writes: Write[] = [
  {
    toolName: "clients.create",
    valid: { name: "Beta Co", contactEmail: "owner@beta.test" },
    invalid: { name: "" },
    route: (_ids, correlationId, body) => clientsRoute.POST(post(correlationId, body)),
    action: (_ids, body) => createClientAction({}, formOf(body)),
    missing: (ids) => ids,
    stored: async () => (await world.clients!.list(TENANT)).map((client) => client.name).sort(),
  },
  {
    toolName: "projects.create",
    valid: { name: "App", budget: 5, timelineStart: "2026-09-01", timelineEnd: "2026-12-01" },
    invalid: { name: "App", budget: -5, timelineStart: "2026-09-01", timelineEnd: "2026-12-01" },
    route: (ids, correlationId, body) =>
      clientProjectsRoute.POST(post(correlationId, body), params({ clientId: ids.clientId })),
    action: (ids, body) => createProjectAction(ids.clientId, {}, formOf(body)),
    missing: (ids) => ({ ...ids, clientId: "client-missing" }),
    stored: async (ids) => (await world.projects!.listByClient(TENANT, ids.clientId)).map((project) => project.name).sort(),
  },
  {
    toolName: "projects.recordSpend",
    valid: { amount: 5 },
    invalid: { amount: -5 },
    route: (ids, correlationId, body) =>
      spendRoute.POST(post(correlationId, body), params({ projectId: ids.projectId })),
    action: (ids, body) => recordProjectSpendAction(ids.projectId, {}, formOf(body)),
    missing: (ids) => ({ ...ids, projectId: "project-missing" }),
    stored: projectState,
  },
  {
    toolName: "projects.bindGithubRepo",
    valid: { githubRepo: "acme/site" },
    invalid: { githubRepo: "not a repo" },
    route: (ids, correlationId, body) =>
      githubRoute.POST(post(correlationId, body), params({ projectId: ids.projectId })),
    action: (ids, body) => bindGithubRepoAction(ids.projectId, {}, formOf(body)),
    missing: (ids) => ({ ...ids, projectId: "project-missing" }),
    stored: projectState,
  },
];

/** Entries written after setUp, in any tenant. */
const newEntries = (before: number) => world.appended.slice(before);

describe.each(writes)("$toolName", (write) => {
  let ids: Ids;
  let before: number;

  beforeEach(async () => {
    vi.clearAllMocks();
    ids = await setUp();
    before = world.appended.length;
    setSession(session("admin"));
  });

  it("leaves exactly one entry through its API route", async () => {
    const response = await write.route(ids, "corr-route", write.valid);

    expect(response.status).toBeLessThan(300);
    expect(newEntries(before)).toHaveLength(1);
    expect(await world.actionLogs!.listByCorrelationId(TENANT, "corr-route")).toEqual([
      expect.objectContaining({ tenantId: TENANT, agentName: "admin", toolName: write.toolName, status: "success" }),
    ]);
  });

  it("leaves exactly one entry through its Server Action", async () => {
    const result = await submit(() => write.action(ids, write.valid));

    expect(result.ok).toBe(true);
    const [entry, ...rest] = newEntries(before);
    expect(rest).toEqual([]);
    expect(entry).toMatchObject({ tenantId: TENANT, agentName: "admin", toolName: write.toolName, status: "success" });
    expect(await world.actionLogs!.listByCorrelationId(TENANT, entry.correlationId)).toHaveLength(1);
  });

  it.each([
    ["a signed-out caller", null, 401],
    ["a Client", session("client"), 403],
  ])("leaves no entry for %s", async (_who, value, status) => {
    setSession(value);

    expect((await write.route(ids, "corr-refused", write.valid)).status).toBe(status);
    expect((await submit(() => write.action(ids, write.valid))).ok).toBe(false);
    expect(newEntries(before)).toEqual([]);
  });

  it("leaves no entry for another tenant's operator", async () => {
    setSession(session("admin", OTHER_TENANT));
    const storedBefore = await write.stored(ids);

    const response = await write.route(ids, "corr-other", write.valid);
    await submit(() => write.action(ids, write.valid));

    // A Client is created in the caller's own tenant; nothing reaches this one.
    if (write.toolName === "clients.create") {
      expect(response.status).toBe(201);
      expect(newEntries(before).map((entry) => entry.tenantId)).toEqual([OTHER_TENANT, OTHER_TENANT]);
    } else {
      expect(response.status).toBe(404);
      expect(newEntries(before)).toEqual([]);
    }
    expect(await write.stored(ids)).toEqual(storedBefore);
  });

  it("leaves no entry for invalid input", async () => {
    expect((await write.route(ids, "corr-invalid", write.invalid)).status).toBe(400);
    expect((await submit(() => write.action(ids, write.invalid))).ok).toBe(false);
    expect(newEntries(before)).toEqual([]);
  });

  it.skipIf(write.toolName === "clients.create")("leaves no entry for a missing Client or Project", async () => {
    const missing = write.missing(ids);

    expect((await write.route(missing, "corr-missing", write.valid)).status).toBe(404);
    expect((await submit(() => write.action(missing, write.valid))).ok).toBe(false);
    expect(newEntries(before)).toEqual([]);
  });

  it("undoes the write and answers 503 when its entry cannot be written", async () => {
    const storedBefore = await write.stored(ids);
    world.failAppend = true;
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const response = await write.route(ids, "corr-outage", write.valid);
    const result = await submit(() => write.action(ids, write.valid));

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      error: "Nothing was saved because the audit log could not be written. Try again.",
    });
    expect(result).toEqual({
      ok: false,
      error: "Nothing was saved because the audit log could not be written. Try again.",
    });
    expect(await write.stored(ids)).toEqual(storedBefore);
    expect(newEntries(before)).toEqual([]);
  });
});
