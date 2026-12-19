import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { auth } from "@/auth";
import { FIXTURE } from "@/lib/agent-runs/schemas";
import type { AuthSession } from "@/lib/auth/session-context";

/**
 * The operator routes that session-route-access.test.ts does not list. Each
 * must refuse an anonymous caller, a Client and an unknown role before it
 * touches storage, and must still reach storage for an operator.
 */
const factories = vi.hoisted(() => {
  const unavailable = new Error("Storage is unavailable");
  const initialize = vi.fn((): unknown => { throw unavailable; });
  return { unavailable, initialize };
});
vi.mock("@/auth", () => ({ auth: vi.fn() }));
vi.mock("@/lib/client-pipeline/workflow-service", () => ({
  executeClientPipelineWorkflow: factories.initialize,
  getClientPipelineWorkflowRun: factories.initialize,
  resumeClientPipelineWorkflow: factories.initialize,
}));
vi.mock("@/lib/operator-pilot/store", () => ({ getPilotStore: factories.initialize }));
vi.mock("@/lib/operator-pilot/draft-suggester", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/operator-pilot/draft-suggester")>()),
  createPilotDraftSuggester: factories.initialize,
}));
vi.mock("@/lib/agent-runs/get-agent-run-service", () => ({
  getAgentRunRepository: factories.initialize,
  getAgentRunService: factories.initialize,
}));
vi.mock("@/lib/evals/get-eval-score-store", () => ({ withEvalScoreStore: factories.initialize }));
vi.mock("@/lib/evals/run-pm-evals", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/evals/run-pm-evals")>()),
  runPmEvalsInSandbox: factories.initialize,
}));
// Building the knowledge base does no I/O; its two methods are the storage calls.
vi.mock("@/lib/rag/get-knowledge-base", () => ({
  getKnowledgeBase: () => ({ ingest: factories.initialize, query: factories.initialize }),
}));

import * as workflow from "./clients/[clientId]/workflow/route";
import * as pilot from "./operator-pilot/route";
import * as pilotLead from "./operator-pilot/[id]/route";
import * as agentRuns from "./projects/[projectId]/agent-runs/route";
import * as pmEvals from "./evals/pm/route";
import * as ragIngest from "./rag/ingest/route";
import * as ragQuery from "./rag/query/route";

const TENANT = "tenant-synthetic";
const PROJECT_ID = "5f1f77bcf86cd799439011aa";
const RUN_ID = "00000000-0000-4000-8000-000000000001";
const LEAD_ID = "00000000-0000-4000-8000-000000000002";

type RouteParams = { clientId: string; projectId: string; id: string };
type Route = {
  label: string;
  feature: "workflow" | "pilot" | "agent runs" | "knowledge base" | "evals";
  method: "GET" | "POST" | "PATCH";
  handler: (request: Request, context: { params: Promise<RouteParams> }) => Promise<Response>;
  query?: string;
  body?: unknown;
  refusals: { anonymous: string; forbidden: string };
};

const standard = { anonymous: "Unauthorized", forbidden: "Forbidden" };
const pilotWords = { anonymous: "Sign in to continue.", forbidden: "Operator access required." };

const routes: Route[] = [
  { label: "/clients/:id/workflow GET", feature: "workflow", method: "GET", handler: workflow.GET, query: `?runId=${RUN_ID}`, refusals: standard },
  { label: "/clients/:id/workflow POST", feature: "workflow", method: "POST", handler: workflow.POST, body: { operation: "start", runId: RUN_ID, leadScore: 70 }, refusals: standard },
  { label: "/operator-pilot GET", feature: "pilot", method: "GET", handler: pilot.GET, refusals: pilotWords },
  { label: "/operator-pilot POST", feature: "pilot", method: "POST", handler: pilot.POST, body: { id: LEAD_ID, name: "Synthetic lead", email: "lead@example.test" }, refusals: pilotWords },
  { label: "/operator-pilot/:id GET", feature: "pilot", method: "GET", handler: pilotLead.GET, refusals: pilotWords },
  { label: "/operator-pilot/:id PATCH", feature: "pilot", method: "PATCH", handler: pilotLead.PATCH, body: { kind: "assess", version: 0, requestId: RUN_ID, score: 70, reason: "Synthetic check" }, refusals: pilotWords },
  { label: "/projects/:id/agent-runs GET", feature: "agent runs", method: "GET", handler: agentRuns.GET, query: `?runId=${RUN_ID}`, refusals: standard },
  { label: "/projects/:id/agent-runs POST", feature: "agent runs", method: "POST", handler: agentRuns.POST, body: { runId: RUN_ID, fixtureId: FIXTURE.id }, refusals: standard },
  { label: "/evals/pm GET", feature: "evals", method: "GET", handler: pmEvals.GET, refusals: standard },
  { label: "/evals/pm POST", feature: "evals", method: "POST", handler: pmEvals.POST, body: {}, refusals: standard },
  { label: "/rag/ingest POST", feature: "knowledge base", method: "POST", handler: ragIngest.POST, body: { sourceId: "synthetic-source", title: "Synthetic note", text: "Synthetic text" }, refusals: standard },
  { label: "/rag/query POST", feature: "knowledge base", method: "POST", handler: ragQuery.POST, body: { query: "synthetic" }, refusals: standard },
];

const session = (role: string, id = "synthetic-user", tenantId = TENANT): AuthSession => ({ user: { id, role, tenantId } });
const setSession = (value: AuthSession) => vi.mocked(auth).mockResolvedValue(value as never);
const call = (route: Route) => route.handler(
  new Request(`http://localhost/api/test${route.query ?? ""}`, {
    method: route.method,
    ...(route.method === "GET" ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(route.body) }),
  }),
  { params: Promise.resolve({ clientId: "client-synthetic", projectId: PROJECT_ID, id: LEAD_ID }) },
);

beforeEach(() => {
  vi.clearAllMocks();
  factories.initialize.mockImplementation(() => { throw factories.unavailable; });
  // Three of these features are off unless switched on. They are all on here,
  // so a refusal below is the access check and not a feature switch.
  vi.stubEnv("VERCEL_ENV", "preview");
  vi.stubEnv("VERCEL_TARGET_ENV", "preview");
  vi.stubEnv("AGENCYOS_BETA_WORKFLOW", "dry-run");
  vi.stubEnv("AGENCYOS_DRY_RUN_WORKFLOW", "");
  vi.stubEnv("AGENCYOS_OPERATOR_PILOT", "true");
  vi.stubEnv("AGENCYOS_OPERATOR_PILOT_REAL_LEADS", "");
  vi.stubEnv("AGENCYOS_AGENT_RUN_ENABLED", "true");
  vi.stubEnv("AGENCYOS_AGENT_RUN_PROTECTED_PREVIEW", "true");
  vi.stubEnv("AGENCYOS_AGENT_RUN_TENANT_ID", TENANT);
  vi.stubEnv("AGENCYOS_AGENT_RUN_PROJECT_ID", PROJECT_ID);
  vi.stubEnv("AGENCYOS_AGENT_RUN_MODEL", "test-model");
  // Eval runs need the chat model connected before they reach the sandbox.
  vi.stubEnv("OPENAI_API_KEY", "sk-synthetic");
  // The pilot handler logs the storage failure scripted above.
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe.each(routes)("$label authorizes before storage", (route) => {
  it("returns 401 without touching storage for an anonymous caller", async () => {
    setSession(null);
    const response = await call(route);
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: route.refusals.anonymous });
    expect(factories.initialize).not.toHaveBeenCalled();
  });

  it("returns 401 for a session that carries no tenant", async () => {
    setSession(session("admin", "synthetic-user", ""));
    const response = await call(route);
    expect(response.status).toBe(401);
    expect(factories.initialize).not.toHaveBeenCalled();
  });

  it.each([
    ["a Client", session("client", "user-client")],
    ["an unknown role", session("viewer")],
  ])("returns 403 without touching storage for %s", async (_who, value) => {
    setSession(value);
    const response = await call(route);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: route.refusals.forbidden });
    expect(factories.initialize).not.toHaveBeenCalled();
  });

  it.each(["admin", "agent-operator"])("reaches storage for %s", async (role) => {
    setSession(session(role));
    await call(route).catch((error: unknown) => expect(error).toBe(factories.unavailable));
    expect(factories.initialize).toHaveBeenCalled();
  });
});

describe("tenant scope comes from the session", () => {
  it("reads a workflow run with the operator's tenant, not one named in the request", async () => {
    setSession(session("agent-operator"));
    factories.initialize.mockResolvedValue({ clientId: "client-synthetic" });

    const response = await workflow.GET(
      new Request(`http://localhost/api/test?runId=${RUN_ID}&tenantId=tenant-other`),
      { params: Promise.resolve({ clientId: "client-synthetic" }) },
    );

    expect(response.status).toBe(200);
    expect(factories.initialize).toHaveBeenCalledWith(TENANT, RUN_ID);
  });

  it("hides a workflow run that belongs to another Client", async () => {
    setSession(session("agent-operator"));
    factories.initialize.mockResolvedValue({ clientId: "client-other" });

    const response = await workflow.GET(
      new Request(`http://localhost/api/test?runId=${RUN_ID}`),
      { params: Promise.resolve({ clientId: "client-synthetic" }) },
    );

    expect(response.status).toBe(404);
  });

  it("lists pilot leads for the operator's tenant only", async () => {
    setSession(session("agent-operator"));
    const list = vi.fn().mockResolvedValue([]);
    factories.initialize.mockResolvedValue({ list });

    const response = await pilot.GET(new Request("http://localhost/api/test?tenantId=tenant-other"));

    expect(response.status).toBe(200);
    expect(list).toHaveBeenCalledWith(TENANT);
  });

  it("refuses an agent run for an operator of another tenant before storage", async () => {
    setSession(session("admin", "synthetic-user", "tenant-other"));

    const response = await call(routes.find((route) => route.handler === agentRuns.POST)!);

    expect(response.status).toBe(403);
    expect(factories.initialize).not.toHaveBeenCalled();
  });

  it.each([
    ["ingests", ragIngest.POST, { sourceId: "synthetic-source", title: "Synthetic note", text: "Synthetic text", tenantId: "tenant-other" }],
    ["queries", ragQuery.POST, { query: "synthetic", tenantId: "tenant-other" }],
  ] as const)("%s the knowledge base for the operator's tenant only", async (_verb, handler, body) => {
    setSession(session("agent-operator"));
    factories.initialize.mockResolvedValue({ id: "doc-synthetic", sourceId: "synthetic-source", title: "Synthetic note" });

    await handler(new Request("http://localhost/api/test", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    }));

    expect(factories.initialize).toHaveBeenCalledTimes(1);
    expect(factories.initialize).toHaveBeenCalledWith(
      TENANT, expect.not.objectContaining({ tenantId: "tenant-other" }));
  });
});

describe("a feature that is switched off", () => {
  it("answers 404 from the pilot routes to everyone, without storage", async () => {
    vi.stubEnv("AGENCYOS_OPERATOR_PILOT", "");
    setSession(session("admin"));

    for (const route of routes.filter((candidate) => candidate.feature === "pilot")) {
      expect((await call(route)).status).toBe(404);
    }
    expect(factories.initialize).not.toHaveBeenCalled();
  });

  it("still answers 401 before saying the workflow or agent runs are off", async () => {
    vi.stubEnv("AGENCYOS_BETA_WORKFLOW", "");
    vi.stubEnv("AGENCYOS_AGENT_RUN_ENABLED", "");
    setSession(null);

    for (const route of routes.filter(({ feature }) => feature === "workflow" || feature === "agent runs")) {
      expect((await call(route)).status).toBe(401);
    }
    expect(factories.initialize).not.toHaveBeenCalled();
  });
});
