import { beforeEach, describe, expect, it, vi } from "vitest";
import { auth } from "@/auth";
import { SEED_CLIENT_ID } from "@/lib/auth/seed-users";
import { ProjectNotFoundError } from "@/lib/projects/project-service";
import { UatChecklistNotFoundError, UatStateError } from "@/lib/uat/uat-service";

const services = vi.hoisted(() => ({ uat: vi.fn(), projects: vi.fn() }));
vi.mock("@/auth", () => ({ auth: vi.fn() }));
vi.mock("@/lib/uat/get-uat-service", () => ({ getUatService: services.uat }));
vi.mock("@/lib/projects/get-project-service", () => ({ getProjectService: services.projects }));

import * as checklist from "./route";
import * as signOff from "./sign-off/route";

const params = { params: Promise.resolve({ projectId: "project-synthetic" }) };
const post = (body: unknown) =>
  new Request("http://localhost/api/test", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
const signIn = (user: { id: string; role: string }) =>
  vi.mocked(auth).mockResolvedValue({ user: { ...user, tenantId: "tenant-synthetic" } } as never);

beforeEach(() => {
  vi.clearAllMocks();
});

describe("UAT checklist route errors", () => {
  it("refuses to replace a signed-off checklist with 409", async () => {
    signIn({ id: "operator-synthetic", role: "agent-operator" });
    services.uat.mockResolvedValue({
      createChecklist: vi.fn().mockRejectedValue(new UatStateError("Checklist already signed off")),
    });

    const response = await checklist.POST(post({ labels: ["Synthetic check"] }), params);

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "Checklist already signed off" });
  });

  it("answers 404 for an unknown Project", async () => {
    signIn({ id: "operator-synthetic", role: "agent-operator" });
    services.uat.mockResolvedValue({
      createChecklist: vi.fn().mockRejectedValue(new ProjectNotFoundError()),
    });

    const response = await checklist.POST(post({ labels: ["Synthetic check"] }), params);

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Project not found" });
  });

  it("answers 404 when a Client signs off a Project with no checklist", async () => {
    signIn({ id: "user-client", role: "client" });
    services.projects.mockResolvedValue({
      get: vi.fn().mockResolvedValue({ id: "project-synthetic", clientId: SEED_CLIENT_ID }),
    });
    services.uat.mockResolvedValue({
      signOff: vi.fn().mockRejectedValue(new UatChecklistNotFoundError()),
    });

    const response = await signOff.POST(post({}), params);

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "UAT checklist not found" });
  });
});
