import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { auth } from "@/auth";
import { createInMemoryAgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import type { AuthSession } from "@/lib/auth/session-context";
import { createInMemoryClientRepository } from "@/lib/clients/client-repository";
import { createClientService } from "@/lib/clients/client-service";
import { createInMemoryBudgetAlertRepository } from "@/lib/projects/budget-alert-repository";
import { createInMemoryProjectRepository } from "@/lib/projects/project-repository";
import { createProjectService, type ProjectService } from "@/lib/projects/project-service";

const mocks = vi.hoisted(() => ({
  projects: undefined as ProjectService | undefined,
  // What useActionState hands the form, so a form can be drawn after any answer of its action.
  formState: {} as Record<string, unknown>,
}));

vi.mock("@/auth", () => ({ auth: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/projects/get-project-service", () => ({
  getProjectService: async () => mocks.projects!,
}));
vi.mock("react", async (importActual) => ({
  ...(await importActual<typeof import("react")>()),
  useActionState: () => [mocks.formState, vi.fn(), false],
}));

import { bindGithubRepoAction, recordProjectSpendAction } from "./actions";
import { BindGithubForm } from "./bind-github-form";
import { RecordSpendForm } from "./record-spend-form";

const TENANT = "tenant-default";
const AUDIT_NOT_WRITTEN = "Nothing was saved because the audit log could not be written. Try again.";

const signIn = (session: AuthSession) => {
  vi.mocked(auth as unknown as () => Promise<AuthSession>).mockResolvedValue(session);
};

const formWith = (field: string, value: string) => {
  const data = new FormData();
  data.set(field, value);
  return data;
};

const createProject = async () => {
  const actionLogs = createInMemoryAgentActionLogRepository();
  const append = vi.spyOn(actionLogs, "append");
  const clients = createClientService(createInMemoryClientRepository());
  mocks.projects = createProjectService(createInMemoryProjectRepository(), clients,
    createInMemoryBudgetAlertRepository(), undefined, actionLogs);
  const client = await clients.create({ tenantId: TENANT, name: "Acme" });
  const project = await mocks.projects.create({ tenantId: TENANT, clientId: client.id, name: "Website",
    budget: 10000, timelineStart: "2026-09-01", timelineEnd: "2026-12-01" });
  return { append, project };
};

const FORMS = [
  {
    name: "Record spend",
    action: recordProjectSpendAction,
    field: "amount",
    valid: "250",
    invalid: "-5",
    message: "Enter an amount greater than zero.",
    render: () => renderToStaticMarkup(createElement(RecordSpendForm, { projectId: "project-1" })),
  },
  {
    name: "Bind GitHub repo",
    action: bindGithubRepoAction,
    field: "githubRepo",
    valid: "acme/site",
    invalid: "not a repository",
    message: "Enter the repository as owner/name, such as acme/website.",
    render: () => renderToStaticMarkup(createElement(BindGithubForm, { projectId: "project-1" })),
  },
] as const;

describe.each(FORMS)("the $name form", ({ action, field, valid, invalid, message, render }) => {
  afterEach(() => {
    vi.restoreAllMocks();
    mocks.formState = {};
  });

  it("answers a valid submit with nothing to show", async () => {
    signIn({ user: { id: "user-operator", role: "agent-operator", tenantId: TENANT } });
    const { project } = await createProject();

    expect(await action(project.id, {}, formWith(field, valid))).toEqual({});
  });

  it("says the value was refused when it is invalid", async () => {
    signIn({ user: { id: "user-operator", role: "agent-operator", tenantId: TENANT } });
    const { project } = await createProject();

    expect(await action(project.id, {}, formWith(field, invalid))).toEqual({
      error: "Nothing was saved: one field needs a change.",
      fieldErrors: { [field]: message },
      invalid: true,
    });
  });

  it("does not blame the value when the audit entry could not be written", async () => {
    signIn({ user: { id: "user-operator", role: "agent-operator", tenantId: TENANT } });
    const { append, project } = await createProject();
    append.mockRejectedValueOnce(new Error("log store down"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    expect(await action(project.id, {}, formWith(field, valid))).toEqual({ error: AUDIT_NOT_WRITTEN });
  });

  it("does not blame the value when the caller may not write", async () => {
    signIn({ user: { id: "user-client", role: "client", tenantId: TENANT } });
    await createProject();

    expect(await action("project-1", {}, formWith(field, valid))).not.toHaveProperty("invalid");
  });

  it("marks the field invalid only for a refused value, and ties every error to it", () => {
    mocks.formState = { error: "Invalid request", invalid: true };
    const refused = render();
    mocks.formState = { error: AUDIT_NOT_WRITTEN };
    const notSaved = render();

    const input = (html: string) => html.match(new RegExp(`<input[^>]*name="${field}"[^>]*>`))![0];
    expect(input(refused)).toContain('aria-invalid="true"');
    expect(input(notSaved)).not.toContain("aria-invalid");
    for (const html of [refused, notSaved]) {
      const errorId = html.match(/<p id="([^"]+)" role="alert"/)![1];
      expect(input(html)).toContain(`aria-describedby="${errorId}"`);
    }
    expect(notSaved).toContain(AUDIT_NOT_WRITTEN);
  });
});
