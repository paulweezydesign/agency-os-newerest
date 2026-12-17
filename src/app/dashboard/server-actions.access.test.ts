import { beforeEach, describe, expect, it, vi } from "vitest";
import { auth } from "@/auth";
import type { AuthSession } from "@/lib/auth/session-context";

/**
 * A Server Action is a public POST endpoint: anyone who knows its ID can call
 * it with any arguments, from any page. So each exported action must refuse a
 * caller who is not an operator before it reads or writes anything, and must
 * take the tenant from the session only.
 * https://nextjs.org/docs/15/app/guides/data-security#built-in-server-actions-security-features
 */
const storage = vi.hoisted(() => {
  const operation = vi.fn();
  // Every method of every service records its name and arguments here.
  const service = new Proxy({}, {
    get: (_target, method) =>
      method === "then" ? undefined : (...args: unknown[]) => operation(method, ...args),
  });
  // The Client and Project services write their own audit entries. An action
  // that appended one beside them would leave two, and would show up here.
  const append = vi.fn();
  // Opening a service opens storage; a refused caller must not get that far.
  const opened = vi.fn();
  const open = async () => {
    opened();
    return service;
  };
  return { operation, service, append, opened, open };
});

vi.mock("@/auth", () => ({ auth: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/clients/get-client-service", () => ({ getClientService: () => storage.open() }));
vi.mock("@/lib/projects/get-project-service", () => ({ getProjectService: () => storage.open() }));
vi.mock("@/lib/tasks/get-task-service", () => ({ getTaskService: () => storage.open() }));
vi.mock("@/lib/policy-gates/get-policy-gate-service", () => ({ getPolicyGateService: () => storage.open() }));
vi.mock("@/lib/agent-action-logs/get-agent-action-log-repository", () => ({
  getAgentActionLogRepository: async () => ({ append: storage.append }),
}));
vi.mock("@/lib/project-artifacts/get-artifact-service", () => ({ getArtifactService: () => storage.open() }));

import { createClientAction } from "./clients/actions";
import { createProjectAction } from "./clients/[clientId]/actions";
import { decidePolicyGateAction, requestClientEmailGateAction } from "./policy-gates/actions";
import {
  bindGithubRepoAction,
  createArtifactAction,
  createTaskAction,
  recordProjectSpendAction,
  sendSowAction,
  updateTaskStatusAction,
} from "./projects/[projectId]/actions";

const TENANT = "tenant-synthetic";

// Valid input for every action, plus a tenant the caller would like to reach.
const form = () => {
  const data = new FormData();
  const fields = {
    tenantId: "tenant-other",
    name: "Synthetic name",
    contactEmail: "lead@client.test",
    budget: "100",
    timelineStart: "2026-01-01",
    timelineEnd: "2026-02-01",
    to: "lead@client.test",
    subject: "Synthetic subject",
    body: "Synthetic body",
    title: "Synthetic title",
    description: "Synthetic description",
    amount: "10",
    githubRepo: "synthetic-owner/synthetic-repo",
    kind: "brief",
  };
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
};

/** `audited`: the service writes this action's audit entry, so it must be told who is acting. */
type Action = { name: string; writes: string; audited?: true; run: () => Promise<unknown> };

const actions: Action[] = [
  { name: "createClientAction", writes: "create", audited: true, run: () => createClientAction({}, form()) },
  { name: "createProjectAction", writes: "create", audited: true, run: () => createProjectAction("client-synthetic", {}, form()) },
  { name: "requestClientEmailGateAction", writes: "request", run: () => requestClientEmailGateAction({}, form()) },
  { name: "decidePolicyGateAction (approve)", writes: "approve", run: () => decidePolicyGateAction("gate-synthetic", "approve") },
  { name: "decidePolicyGateAction (deny)", writes: "deny", run: () => decidePolicyGateAction("gate-synthetic", "deny") },
  { name: "decidePolicyGateAction (recover)", writes: "recover", run: () => decidePolicyGateAction("gate-synthetic", "recover") },
  { name: "createTaskAction", writes: "create", run: () => createTaskAction("project-synthetic", {}, form()) },
  { name: "updateTaskStatusAction", writes: "update", run: () => updateTaskStatusAction("project-synthetic", "task-synthetic", "done") },
  { name: "recordProjectSpendAction", writes: "recordSpend", audited: true, run: () => recordProjectSpendAction("project-synthetic", {}, form()) },
  { name: "bindGithubRepoAction", writes: "bindGithubRepo", audited: true, run: () => bindGithubRepoAction("project-synthetic", {}, form()) },
  { name: "createArtifactAction", writes: "createProjectBrief", run: () => createArtifactAction("project-synthetic", {}, form()) },
  { name: "sendSowAction", writes: "sendSowToClient", run: () => sendSowAction("project-synthetic", "artifact-synthetic") },
];

const session = (role: string, id = "synthetic-user", tenantId = TENANT): AuthSession => ({ user: { id, role, tenantId } });
const setSession = (value: AuthSession) => vi.mocked(auth).mockResolvedValue(value as never);

beforeEach(() => {
  vi.clearAllMocks();
  // One answer fits every service. As a gate, "denied" needs no other field to be described.
  storage.operation.mockResolvedValue({ id: "record-synthetic", status: "denied" });
});

describe.each(actions)("$name", (action) => {
  it.each([
    ["an anonymous caller", null, "Unauthorized"],
    ["a session that carries no tenant", session("admin", "synthetic-user", ""), "Unauthorized"],
    ["a Client", session("client", "user-client"), "Forbidden"],
    ["an unknown role", session("viewer"), "Forbidden"],
  ])("opens no storage, and reads and writes nothing, for %s", async (_who, value, refusal) => {
    setSession(value);

    const result = await action.run();

    expect(storage.opened).not.toHaveBeenCalled();
    expect(storage.operation).not.toHaveBeenCalled();
    expect(storage.append).not.toHaveBeenCalled();
    // updateTaskStatusAction reports nothing to its caller either way.
    if (result !== undefined) expect(result).toMatchObject({ error: expect.stringContaining(refusal) });
  });

  it.each(["admin", "agent-operator"])("writes within the session's tenant for %s", async (role) => {
    setSession(session(role));

    await action.run();

    expect(storage.operation).toHaveBeenCalledTimes(1);
    expect(storage.operation).toHaveBeenCalledWith(action.writes, expect.objectContaining({ tenantId: TENANT }));
    expect(storage.append).not.toHaveBeenCalled();
    if (action.audited) {
      expect(storage.operation).toHaveBeenCalledWith(
        action.writes,
        expect.objectContaining({ tenantId: TENANT, actorName: role, correlationId: expect.any(String) }),
      );
    }
  });
});
