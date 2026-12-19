import { beforeEach, describe, expect, it, vi } from "vitest";
import { auth } from "@/auth";
import type { AuthSession } from "@/lib/auth/session-context";

/**
 * The agent history and memory routes, and the memory route's PATCH that edits
 * Client notes. Each must refuse an anonymous caller,
 * a Client and an unknown role before it loads memory, answer 404 for a name
 * no chat exists for, and still reach memory for an operator.
 */
const factories = vi.hoisted(() => {
  const unavailable = new Error("Storage is unavailable");
  const initialize = vi.fn((): unknown => { throw unavailable; });
  return { unavailable, initialize };
});
vi.mock("@/auth", () => ({ auth: vi.fn() }));
vi.mock("@/lib/agents/agent-memory", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/agents/agent-memory")>()),
  getAgentMemory: factories.initialize,
}));

import * as history from "./agents/[name]/history/route";
import * as memory from "./agents/[name]/memory/route";

const TENANT = "tenant-synthetic";

type Route = {
  label: string;
  method?: "GET" | "PATCH";
  body?: unknown;
  handler: (request: Request, context: { params: Promise<{ name: string }> }) => Promise<Response>;
};

const routes: Route[] = [
  { label: "/agents/:name/history GET", handler: history.GET },
  { label: "/agents/:name/memory GET", handler: memory.GET },
  {
    label: "/agents/:name/memory PATCH",
    method: "PATCH",
    body: { action: "deleteClient", client: "Harbor Dental" },
    handler: memory.PATCH,
  },
];

const session = (role: string, id = "synthetic-user", tenantId = TENANT): AuthSession => ({ user: { id, role, tenantId } });
const setSession = (value: AuthSession) => vi.mocked(auth).mockResolvedValue(value as never);
const call = (route: Route, name = "project-manager") =>
  route.handler(
    new Request("http://localhost/api/test", {
      method: route.method ?? "GET",
      ...(route.body === undefined
        ? {}
        : { headers: { "content-type": "application/json" }, body: JSON.stringify(route.body) }),
    }),
    { params: Promise.resolve({ name }) },
  );

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  factories.initialize.mockImplementation(() => { throw factories.unavailable; });
});

describe.each(routes)("$label authorizes before memory", (route) => {
  it("returns 401 without loading memory for an anonymous caller", async () => {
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
  ])("returns 403 without loading memory for %s", async (_who, value) => {
    setSession(value);
    const response = await call(route);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "Forbidden" });
    expect(factories.initialize).not.toHaveBeenCalled();
  });

  it.each(["not-an-agent", "spawned:", "spawned:../../x", "project-manager:other"])(
    "returns 404 without loading memory for the name %s",
    async (name) => {
      setSession(session("admin"));
      const response = await call(route, name);
      expect(response.status).toBe(404);
      expect(factories.initialize).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["admin", "project-manager"],
    ["agent-operator", "research"],
    ["admin", "spawned:4f9c2d1e-0b7a-4c55-9e12-3a6b8d7f0c21"],
  ])("reaches memory for %s with %s", async (role, name) => {
    setSession(session(role));
    const response = await call(route, name);
    expect(factories.initialize).toHaveBeenCalled();
    // The memory store is down in this test, which the route answers as 503.
    expect(response.status).toBe(503);
  });
});
