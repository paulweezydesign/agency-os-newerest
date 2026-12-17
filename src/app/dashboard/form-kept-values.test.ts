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
  requestDepositAction: vi.fn(),
  bindGithubRepoAction: vi.fn(),
}));
vi.mock("./policy-gates/actions", () => ({ requestClientEmailGateAction: vi.fn() }));

// The state a form holds after a failed save: the error and what was typed.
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
const { RequestDepositForm } = await import("./projects/[projectId]/request-deposit-form");
const { BindGithubForm } = await import("./projects/[projectId]/bind-github-form");
const { RequestClientEmailForm } = await import("./policy-gates/request-client-email-form");

const render = (component: FunctionComponent<never>, props: object = {}) =>
  renderToStaticMarkup(createElement(component as FunctionComponent<object>, props));

const failed = (values: Record<string, string>) => {
  formState = { error: "Invalid request", values };
};

beforeEach(() => {
  formState = {};
});

describe("a form whose save failed keeps what was typed and shows the error", () => {
  it("new client", () => {
    failed({ name: "Acme Co", contactEmail: "lead@acme.test" });
    const html = render(CreateClientForm);
    expect(html).toMatch(/name="name"[^>]*value="Acme Co"/);
    expect(html).toMatch(/name="contactEmail"[^>]*value="lead@acme.test"/);
    expect(html).toMatch(/role="alert"[^>]*>Invalid request</);
  });

  it("new project", () => {
    failed({ name: "Site rebuild", budget: "-5", timelineStart: "2027-01-04", timelineEnd: "2027-02-01" });
    const html = render(CreateProjectForm, { clientId: "c1" });
    expect(html).toMatch(/name="name"[^>]*value="Site rebuild"/);
    expect(html).toMatch(/name="budget"[^>]*value="-5"/);
    expect(html).toMatch(/name="timelineStart"[^>]*value="2027-01-04"/);
    expect(html).toMatch(/name="timelineEnd"[^>]*value="2027-02-01"/);
    expect(html).toContain("Invalid request");
  });

  it("new task", () => {
    failed({ title: "Write copy", description: "Hero and about page", assignee: "not-an-email" });
    const html = render(CreateTaskForm, { projectId: "p1" });
    expect(html).toMatch(/name="title"[^>]*value="Write copy"/);
    expect(html).toMatch(/<textarea[^>]*name="description"[^>]*>Hero and about page<\/textarea>/);
    expect(html).toMatch(/name="assignee"[^>]*value="not-an-email"/);
    expect(html).toContain("Invalid request");
  });

  it("new artifact, including the kind that was picked", () => {
    failed({ kind: "sow", title: "Statement of work", body: "Scope" });
    const html = render(CreateArtifactForm, { projectId: "p1" });
    expect(html).toMatch(/<option value="sow" selected="">/);
    expect(html).toMatch(/name="title"[^>]*value="Statement of work"/);
    expect(html).toMatch(/<textarea[^>]*name="body"[^>]*>Scope<\/textarea>/);
    expect(html).toContain("Invalid request");
  });

  it("recorded spend", () => {
    failed({ amount: "99999999" });
    const html = render(RecordSpendForm, { projectId: "p1" });
    expect(html).toMatch(/name="amount"[^>]*value="99999999"/);
    expect(html).toContain("Invalid request");
  });

  it("GitHub repo, over the repo already bound", () => {
    failed({ githubRepo: "not a repo" });
    const html = render(BindGithubForm, { projectId: "p1", githubRepo: "acme/site" });
    expect(html).toMatch(/name="githubRepo"[^>]*value="not a repo"/);
    expect(html).not.toContain('value="acme/site"');
    expect(html).toContain("Invalid request");
  });

  it("client email, including a subject the user cleared", () => {
    failed({ to: "client@acme.test", subject: "", body: "Hi there" });
    const html = render(RequestClientEmailForm);
    expect(html).toMatch(/name="to"[^>]*value="client@acme.test"/);
    expect(html).not.toContain('value="AgencyOS update"');
    expect(html).toMatch(/<textarea[^>]*name="body"[^>]*>Hi there<\/textarea>/);
    expect(html).toContain("Invalid request");
  });
});

describe("the Record spend and Bind GitHub fields keep the text and blame it only when it was refused", () => {
  it.each([
    { form: RecordSpendForm, field: "amount", typed: "-5" },
    { form: RequestDepositForm, field: "amount", typed: "-5" },
    { form: BindGithubForm, field: "githubRepo", typed: "not a repo" },
  ])("$field", ({ form, field, typed }) => {
    const input = (html: string) => html.match(new RegExp(`<input[^>]*name="${field}"[^>]*>`))![0];
    formState = { error: "Invalid request", invalid: true, values: { [field]: typed } };
    const refused = input(render(form, { projectId: "p1" }));
    formState = { error: "The save did not go through.", values: { [field]: typed } };
    const notSent = input(render(form, { projectId: "p1" }));

    expect(refused).toContain(`value="${typed}"`);
    expect(refused).toContain('aria-invalid="true"');
    expect(notSent).toContain(`value="${typed}"`);
    expect(notSent).not.toContain("aria-invalid");
  });
});

describe("before any save, the forms show their usual defaults", () => {
  it("keeps the email subject, artifact kind and bound repo defaults", () => {
    expect(render(RequestClientEmailForm)).toContain('value="AgencyOS update"');
    expect(render(CreateArtifactForm, { projectId: "p1" })).toMatch(/<option value="brief" selected="">/);
    expect(render(BindGithubForm, { projectId: "p1", githubRepo: "acme/site" })).toContain('value="acme/site"');
    expect(render(CreateTaskForm, { projectId: "p1" })).not.toContain("role=\"alert\"");
  });
});
