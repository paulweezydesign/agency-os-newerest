import { afterEach, describe, expect, it, vi } from "vitest";
import { auth } from "@/auth";
import {
  createInMemoryAgentActionLogRepository,
  type AgentActionLogRepository,
} from "@/lib/agent-action-logs/agent-action-log-repository";
import type { AuthSession } from "@/lib/auth/session-context";
import { createInMemoryClientRepository } from "@/lib/clients/client-repository";
import { createClientService, type ClientService } from "@/lib/clients/client-service";

const world = vi.hoisted(() => ({
  service: undefined as ClientService | undefined,
}));

vi.mock("@/auth", () => ({ auth: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/clients/get-client-service", () => ({
  getClientService: async () => world.service!,
}));

import { createClientAction } from "./actions";

const signIn = (role: string) => {
  const session: AuthSession = { user: { id: "user-1", role, tenantId: "tenant-default" } };
  vi.mocked(auth as unknown as () => Promise<AuthSession>).mockResolvedValue(session);
};

const form = (name: string) => {
  const data = new FormData();
  data.set("name", name);
  data.set("contactEmail", "owner@acme.test");
  return data;
};

const useLog = (actionLogs: AgentActionLogRepository) => {
  world.service = createClientService(createInMemoryClientRepository(), actionLogs);
  return vi.spyOn(actionLogs, "append");
};

describe("createClientAction", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("names each refused field: a name of spaces and an email Zod refuses", async () => {
    signIn("agent-operator");
    useLog(createInMemoryAgentActionLogRepository());
    const data = form("   ");
    data.set("contactEmail", "a@b");

    expect(await createClientAction({}, data)).toEqual({
      error: "Nothing was saved: 2 fields need a change.",
      fieldErrors: {
        name: "Enter the client's name.",
        contactEmail: "Enter one email address, such as name@example.com.",
      },
    });
    expect(await world.service!.list("tenant-default")).toEqual([]);
  });

  it.each(["agent-operator", "admin"])(
    "writes one clients.create entry naming the %s and a fresh correlation id per submit",
    async (role) => {
      signIn(role);
      const append = useLog(createInMemoryAgentActionLogRepository());

      await createClientAction({}, form("Acme Co"));
      await createClientAction({}, form("Beta Co"));

      expect(append).toHaveBeenCalledTimes(2);
      const [first, second] = append.mock.calls.map(([entry]) => entry);
      expect(first).toMatchObject({
        tenantId: "tenant-default",
        agentName: role,
        toolName: "clients.create",
        input: { name: "Acme Co", contactEmail: "owner@acme.test" },
        correlationId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      });
      expect(second!.correlationId).not.toBe(first!.correlationId);
    },
  );

  it("shows why nothing was saved when the entry cannot be written", async () => {
    signIn("agent-operator");
    const append = useLog(createInMemoryAgentActionLogRepository());
    append.mockRejectedValueOnce(new Error("log store down"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const state = await createClientAction({}, form("Acme Co"));

    expect(state).toEqual({
      error: "Nothing was saved because the audit log could not be written. Try again.",
    });
    expect(await world.service!.list("tenant-default")).toEqual([]);
  });
});
