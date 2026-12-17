import { createElement, type FunctionComponent } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Each form's server action reads the session and the database; the markup only needs its name.
vi.mock("./clients/actions", () => ({ createClientAction: vi.fn() }));
vi.mock("./clients/[clientId]/actions", () => ({ createProjectAction: vi.fn() }));
vi.mock("./projects/[projectId]/actions", () => ({
  createTaskAction: vi.fn(),
  createArtifactAction: vi.fn(),
  recordProjectSpendAction: vi.fn(),
  bindGithubRepoAction: vi.fn(),
}));
vi.mock("./policy-gates/actions", () => ({ requestClientEmailGateAction: vi.fn() }));

// The state a form holds after its save was refused.
let formState: Record<string, unknown> = {};
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, useActionState: () => [formState, vi.fn(), false] };
});

const { CreateClientForm } = await import("./clients/create-client-form");
const { CreateProjectForm } = await import("./clients/[clientId]/create-project-form");
const { CreateTaskForm } = await import("./projects/[projectId]/create-task-form");
const { CreateArtifactForm } = await import("./projects/[projectId]/create-artifact-form");
const { RecordSpendForm } = await import("./projects/[projectId]/record-spend-form");
const { BindGithubForm } = await import("./projects/[projectId]/bind-github-form");
const { RequestClientEmailForm } = await import("./policy-gates/request-client-email-form");

const render = (component: FunctionComponent<never>, props: object = {}) =>
  renderToStaticMarkup(createElement(component as FunctionComponent<object>, props));

const field = (html: string, name: string) =>
  html.match(new RegExp(`<(?:input|textarea|select)[^>]*name="${name}"[^>]*>`))![0];

const MULTI_FIELD_FORMS = [
  { name: "new client", component: CreateClientForm, props: {}, fields: ["name", "contactEmail"] },
  {
    name: "new project",
    component: CreateProjectForm,
    props: { clientId: "c1" },
    fields: ["name", "budget", "timelineStart", "timelineEnd"],
  },
  { name: "new task", component: CreateTaskForm, props: { projectId: "p1" }, fields: ["title", "description", "assignee"] },
  { name: "new artifact", component: CreateArtifactForm, props: { projectId: "p1" }, fields: ["kind", "title", "body"] },
  { name: "client email", component: RequestClientEmailForm, props: {}, fields: ["to", "subject", "body"] },
] as const;

beforeEach(() => {
  formState = {};
});

describe.each(MULTI_FIELD_FORMS)("the $name form", ({ component, props, fields }) => {
  it.each(fields)("puts a refusal of %s next to that field, and marks no other", (refused) => {
    const message = `What is wrong with ${refused}.`;
    formState = {
      error: "Nothing was saved: one field needs a change.",
      fieldErrors: { [refused]: message },
    };
    const html = render(component as FunctionComponent<never>, props);

    const element = field(html, refused);
    expect(element).toContain('aria-invalid="true"');
    const describedBy = element.match(/aria-describedby="([^"]+)"/)![1];
    expect(html).toMatch(new RegExp(`<span id="${describedBy}"[^>]*>${message}</span>`));
    for (const other of fields.filter((name) => name !== refused)) {
      expect(field(html, other)).not.toContain("aria-invalid");
    }
    expect(html).toMatch(/role="alert"[^>]*>Nothing was saved: one field needs a change\.</);
  });

  it("marks no field when the save failed for another reason", () => {
    formState = { error: "Nothing was saved because the audit log could not be written. Try again." };
    const html = render(component as FunctionComponent<never>, props);
    expect(html).not.toContain('aria-invalid="');
    expect(html).toContain("audit log could not be written");
  });
});

describe.each([
  { name: "record spend", component: RecordSpendForm, field: "amount" },
  { name: "bind GitHub repo", component: BindGithubForm, field: "githubRepo" },
])("the one-field $name form", ({ component, field: name }) => {
  it("says what is wrong with the field in the line tied to it", () => {
    formState = {
      error: "Nothing was saved: one field needs a change.",
      fieldErrors: { [name]: "Say it plainly." },
      invalid: true,
    };
    const html = render(component as FunctionComponent<never>, { projectId: "p1" });

    const errorId = html.match(/<p id="([^"]+)" role="alert"[^>]*>Say it plainly\.<\/p>/)![1];
    expect(field(html, name)).toContain(`aria-describedby="${errorId}"`);
    expect(field(html, name)).toContain('aria-invalid="true"');
  });
});
