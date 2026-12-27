import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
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
  // Each getter opens storage (connectMongo) before it returns its service.
  const getters = {
    getClientService: vi.fn(async () => service).mockName("getClientService"),
    getProjectService: vi.fn(async () => service).mockName("getProjectService"),
    getTaskService: vi.fn(async () => service).mockName("getTaskService"),
    getPolicyGateService: vi.fn(async () => service).mockName("getPolicyGateService"),
    getArtifactService: vi.fn(async () => service).mockName("getArtifactService"),
    getBriefIntakeService: vi.fn(async () => service).mockName("getBriefIntakeService"),
    getDepositService: vi.fn(async () => service).mockName("getDepositService"),
  };
  return { operation, service, append, getters };
});

vi.mock("@/auth", () => ({ auth: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/clients/get-client-service", () => ({ getClientService: storage.getters.getClientService }));
vi.mock("@/lib/projects/get-project-service", () => ({ getProjectService: storage.getters.getProjectService }));
vi.mock("@/lib/tasks/get-task-service", () => ({ getTaskService: storage.getters.getTaskService }));
vi.mock("@/lib/policy-gates/get-policy-gate-service", () => ({ getPolicyGateService: storage.getters.getPolicyGateService }));
vi.mock("@/lib/agent-action-logs/get-agent-action-log-repository", () => ({
  getAgentActionLogRepository: async () => ({ append: storage.append }),
}));
vi.mock("@/lib/project-artifacts/get-artifact-service", () => ({ getArtifactService: storage.getters.getArtifactService }));
vi.mock("@/lib/project-artifacts/get-brief-intake-service", () => ({ getBriefIntakeService: storage.getters.getBriefIntakeService }));
vi.mock("@/lib/stripe/get-deposit-service", () => ({ getDepositService: storage.getters.getDepositService }));

import { createClientAction } from "./clients/actions";
import { createProjectAction } from "./clients/[clientId]/actions";
import { decidePolicyGateAction, requestClientEmailGateAction } from "./policy-gates/actions";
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
    source: "Synthetic client request",
    objectives: "Synthetic objective",
    deliverables: "Synthetic deliverable",
    constraints: "Synthetic constraint",
    assumptions: "Synthetic assumption",
    risks: "Synthetic risk",
    unansweredQuestions: "Synthetic question",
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
  { name: "requestDepositAction", writes: "requestDeposit", run: () => requestDepositAction("project-synthetic", {}, form()) },
  { name: "bindGithubRepoAction", writes: "bindGithubRepo", audited: true, run: () => bindGithubRepoAction("project-synthetic", {}, form()) },
  { name: "createArtifactAction", writes: "createProjectBrief", run: () => createArtifactAction("project-synthetic", {}, form()) },
  { name: "generateStructuredBriefAction", writes: "generate", audited: true, run: () => generateStructuredBriefAction("project-synthetic", {}, form()) },
  { name: "updateStructuredBriefAction", writes: "updateProjectBrief", audited: true, run: () => updateStructuredBriefAction("project-synthetic", "artifact-synthetic", {}, form()) },
  { name: "sendSowAction", writes: "sendSowToClient", run: () => sendSowAction("project-synthetic", "artifact-synthetic") },
];

const session = (role: string, id = "synthetic-user", tenantId = TENANT): AuthSession => ({ user: { id, role, tenantId } });
const setSession = (value: AuthSession | null) => vi.mocked(auth).mockResolvedValue(value as never);

const refused: [string, AuthSession | null, string][] = [
  ["an anonymous caller", null, "Unauthorized"],
  ["a session that carries no tenant", session("admin", "synthetic-user", ""), "Unauthorized"],
  ["a Client", session("client", "user-client"), "Forbidden"],
  ["an unknown role", session("viewer"), "Forbidden"],
];

const expectNothingDone = () => {
  for (const getter of Object.values(storage.getters)) expect(getter).not.toHaveBeenCalled();
  expect(storage.operation).not.toHaveBeenCalled();
  expect(storage.append).not.toHaveBeenCalled();
  expect(revalidatePath).not.toHaveBeenCalled();
  expect(redirect).not.toHaveBeenCalled();
};

beforeEach(() => {
  vi.clearAllMocks();
  // One answer fits every service. As a gate, "denied" needs no other field to be described.
  storage.operation.mockResolvedValue({ id: "record-synthetic", status: "denied" });
});

describe.each(actions)("$name", (action) => {
  it.each(refused)("refuses %s before it opens storage", async (_who, value, refusal) => {
    setSession(value);

    const result = await action.run();

    expectNothingDone();
    // updateTaskStatusAction answers a refused caller with nothing.
    if (action.name === "updateTaskStatusAction") expect(result).toBeUndefined();
    else expect(result).toEqual({ error: refusal });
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

describe("requestClientEmailGateAction with an email that could never be sent", () => {
  it.each(refused)("gives %s the refusal, not the email's fault", async (_who, value, refusal) => {
    setSession(value);
    const data = form();
    data.set("to", "Lead <lead@client.test>");

    const result = await requestClientEmailGateAction({}, data);

    expectNothingDone();
    expect(result).toEqual({ error: refusal });
  });
});
