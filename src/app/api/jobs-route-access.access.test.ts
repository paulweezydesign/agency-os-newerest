import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { auth } from "@/auth";
import type { AuthSession } from "@/lib/auth/session-context";
import { JOB_KICKOFF_OFF } from "@/lib/jobs/jobs-api";

/**
 * The job kickoff routes. Each must refuse an anonymous caller, a Client and
 * an unknown role before it touches storage, answer 404 while the kickoff is
 * switched off, and still reach storage for an operator.
 */
const factories = vi.hoisted(() => {
  const unavailable = new Error("Storage is unavailable");
  const initialize = vi.fn((): unknown => { throw unavailable; });
  return { unavailable, initialize };
});
vi.mock("@/auth", () => ({ auth: vi.fn() }));
vi.mock("@/lib/jobs/get-kickoff-service", () => ({ getKickoffService: factories.initialize }));

import * as job from "./jobs/[jobId]/route";
import * as decision from "./jobs/[jobId]/decision/route";
import * as projectJobs from "./projects/[projectId]/jobs/route";

const TENANT = "tenant-synthetic";
const PROJECT_ID = "5f1f77bcf86cd799439011aa";
const JOB_ID = "5f1f77bcf86cd799439011bb";

type Route = {
  label: string;
  method: "GET" | "POST";
  handler: (request: Request, context: { params: Promise<{ projectId: string; jobId: string }> }) => Promise<Response>;
  body?: unknown;
};

const routes: Route[] = [
  { label: "/projects/:id/jobs GET", method: "GET", handler: projectJobs.GET },
  { label: "/projects/:id/jobs POST", method: "POST", handler: projectJobs.POST, body: { description: "Synthetic site build" } },
  { label: "/jobs/:id GET", method: "GET", handler: job.GET },
  { label: "/jobs/:id/decision POST", method: "POST", handler: decision.POST, body: { decision: "approve" } },
];

const session = (role: string, id = "synthetic-user", tenantId = TENANT): AuthSession => ({ user: { id, role, tenantId } });
const setSession = (value: AuthSession) => vi.mocked(auth).mockResolvedValue(value as never);
const call = (route: Route) => route.handler(
  new Request("http://localhost/api/test", {
    method: route.method,
    ...(route.method === "GET" ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(route.body) }),
  }),
  { params: Promise.resolve({ projectId: PROJECT_ID, jobId: JOB_ID }) },
);

beforeEach(() => {
  vi.clearAllMocks();
  factories.initialize.mockImplementation(() => { throw factories.unavailable; });
  vi.stubEnv("AGENCYOS_JOB_KICKOFF_ENABLED", "true");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe.each(routes)("$label authorizes before storage", (route) => {
  it("returns 401 without touching storage for an anonymous caller", async () => {
    setSession(null);
    const response = await call(route);
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "Unauthorized" });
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
    expect(await response.json()).toEqual({ error: "Forbidden" });
    expect(factories.initialize).not.toHaveBeenCalled();
  });

  it("returns 404 without touching storage while the kickoff is switched off", async () => {
    vi.stubEnv("AGENCYOS_JOB_KICKOFF_ENABLED", "");
    setSession(session("admin"));
    const response = await call(route);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: JOB_KICKOFF_OFF });
    expect(factories.initialize).not.toHaveBeenCalled();
  });

  it.each(["admin", "agent-operator"])("reaches storage for %s", async (role) => {
    setSession(session(role));
    await call(route).catch((error: unknown) => expect(error).toBe(factories.unavailable));
    expect(factories.initialize).toHaveBeenCalled();
  });
});
