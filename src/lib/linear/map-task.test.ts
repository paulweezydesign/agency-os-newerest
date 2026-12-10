import { describe, expect, it } from "vitest";
import type { Task } from "@/lib/tasks/schemas";
import { linearIssueUpdateEventSchema } from "./linear-webhook-schemas";
import { mapAgencyTaskToLinear, mapLinearIssueUpdate } from "./map-task";
import {
  issueUpdatePayload,
  LINEAR_STATES,
  LINEAR_USERS,
  type IssueUpdateOptions,
} from "./testing/linear-webhook-fixtures";

const baseTask = (overrides: Partial<Task> = {}): Task => ({
  id: "task-1",
  tenantId: "tenant-a",
  projectId: "project-1",
  title: "Draft homepage",
  description: "Agency scope",
  status: "todo",
  assignee: "alice@agency.test",
  mondayItemId: null,
  linearIssueId: null,
  createdAt: "2026-08-11T00:00:00.000Z",
  updatedAt: "2026-08-11T00:00:00.000Z",
  ...overrides,
});

const event = (options: IssueUpdateOptions = {}) =>
  linearIssueUpdateEventSchema.parse(issueUpdatePayload(options));

describe("mapAgencyTaskToLinear", () => {
  it("maps status, assignee, and AgencyOS-owned title/description for outbound", () => {
    expect(mapAgencyTaskToLinear(baseTask({ status: "in_progress" }))).toEqual({
      title: "Draft homepage",
      description: "Agency scope",
      status: "started",
      assignee: "alice@agency.test",
    });
  });

  it("maps done to completed and null assignee", () => {
    expect(
      mapAgencyTaskToLinear(baseTask({ status: "done", assignee: null })),
    ).toEqual({
      title: "Draft homepage",
      description: "Agency scope",
      status: "completed",
      assignee: null,
    });
  });
});

describe("mapLinearIssueUpdate", () => {
  it("applies a status change and leaves the assignee alone", () => {
    const change = mapLinearIssueUpdate(
      event({
        state: LINEAR_STATES.inProgress,
        assignee: LINEAR_USERS.bob,
        updatedFrom: { stateId: LINEAR_STATES.todo.id },
      }),
      baseTask({ assignee: "someone-else@agency.test" }),
    );

    expect(change).toEqual({
      patch: { status: "in_progress" },
      rejectedFields: [],
      conflicts: [],
    });
  });

  it.each([
    [LINEAR_STATES.todo, "todo"],
    [LINEAR_STATES.inProgress, "in_progress"],
    [LINEAR_STATES.done, "done"],
  ] as const)("maps the %o state type to %s", (state, status) => {
    const change = mapLinearIssueUpdate(
      event({ state, updatedFrom: { stateId: "previous-state" } }),
      baseTask({ status: status === "done" ? "todo" : "done" }),
    );
    expect(change.patch).toEqual({ status });
  });

  it("logs a state with no AgencyOS equivalent as a conflict and changes nothing", () => {
    const change = mapLinearIssueUpdate(
      event({ state: LINEAR_STATES.canceled, updatedFrom: { stateId: LINEAR_STATES.todo.id } }),
      baseTask(),
    );

    expect(change.patch).toEqual({});
    expect(change.conflicts).toEqual([
      'Linear status "Canceled" has no AgencyOS equivalent, so the Task status was left as it is',
    ]);
  });

  it("names a new Linear assignee by email", () => {
    const change = mapLinearIssueUpdate(
      event({ assignee: LINEAR_USERS.bob, updatedFrom: { assigneeId: LINEAR_USERS.alice.id } }),
      baseTask(),
    );

    expect(change.patch).toEqual({ assignee: "bob@agency.test" });
  });

  it.each(["Alice Doe", "ALICE@agency.test", " alice@agency.test "])(
    "keeps the AgencyOS assignee %j when it names the same Linear user",
    (assignee) => {
      const change = mapLinearIssueUpdate(
        event({ assignee: LINEAR_USERS.alice, updatedFrom: { assigneeId: null } }),
        baseTask({ assignee }),
      );
      expect(change.patch).toEqual({});
    },
  );

  it("clears the assignee when the issue is unassigned in Linear", () => {
    const change = mapLinearIssueUpdate(
      event({ assignee: null, updatedFrom: { assigneeId: LINEAR_USERS.alice.id } }),
      baseTask(),
    );

    expect(change.patch).toEqual({ assignee: null });
  });

  it("does not guess an assignee Linear did not name", () => {
    const payload = issueUpdatePayload({ updatedFrom: { assigneeId: null } });
    const change = mapLinearIssueUpdate(
      linearIssueUpdateEventSchema.parse({
        ...payload,
        data: { ...payload.data, assigneeId: LINEAR_USERS.bob.id, assignee: null },
      }),
      baseTask(),
    );

    expect(change.patch).toEqual({});
    expect(change.conflicts).toHaveLength(1);
  });

  it("leaves out values the Task already holds", () => {
    const change = mapLinearIssueUpdate(
      event({
        state: LINEAR_STATES.inProgress,
        assignee: LINEAR_USERS.alice,
        updatedFrom: { stateId: LINEAR_STATES.todo.id, assigneeId: null },
      }),
      baseTask({ status: "in_progress" }),
    );

    expect(change).toEqual({ patch: {}, rejectedFields: [], conflicts: [] });
  });

  it("ignores fields that did not change in Linear", () => {
    const change = mapLinearIssueUpdate(
      event({
        title: "Renamed long ago",
        state: LINEAR_STATES.done,
        assignee: LINEAR_USERS.bob,
        updatedFrom: { priority: 0 },
      }),
      baseTask(),
    );

    expect(change).toEqual({ patch: {}, rejectedFields: [], conflicts: [] });
  });

  it("rejects title and description edits made in Linear", () => {
    const change = mapLinearIssueUpdate(
      event({
        title: "Hijacked title",
        description: "Hijacked description",
        updatedFrom: { title: "Draft homepage", description: "Agency scope" },
      }),
      baseTask(),
    );

    expect(change).toEqual({
      patch: {},
      rejectedFields: ["title", "description"],
      conflicts: [],
    });
  });

  it("does not reject a title or description that matches AgencyOS", () => {
    const change = mapLinearIssueUpdate(
      event({
        description: null,
        updatedFrom: { title: "Old", descriptionData: "{}" },
      }),
      baseTask({ description: "" }),
    );

    expect(change.rejectedFields).toEqual([]);
  });
});
