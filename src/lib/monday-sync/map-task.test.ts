import { describe, expect, it } from "vitest";
import type { Task } from "@/lib/tasks/schemas";
import {
  mapAgencyTaskToMonday,
  mirroredDescription,
  mirroredTitle,
  mondayFieldChange,
  mondayLabelToStatus,
  readMondayBoardMapping,
} from "./map-task";
import { BOARD } from "./testing/monday-webhook-fixtures";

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

describe("mapAgencyTaskToMonday", () => {
  it("maps status, assignee, and AgencyOS-owned title/description for outbound", () => {
    expect(mapAgencyTaskToMonday(baseTask({ status: "in_progress" }))).toEqual({
      title: "Draft homepage",
      description: "Agency scope",
      status: "working_on_it",
      assignee: "alice@agency.test",
    });
  });

  it("maps done and null assignee", () => {
    expect(
      mapAgencyTaskToMonday(baseTask({ status: "done", assignee: null })),
    ).toEqual({
      title: "Draft homepage",
      description: "Agency scope",
      status: "done",
      assignee: null,
    });
  });

  it("shortens a long title and description to Monday.com's limits", () => {
    const mapped = mapAgencyTaskToMonday(
      baseTask({ title: "t".repeat(300), description: "d".repeat(2_500) }),
    );

    expect([...mapped.title]).toHaveLength(255);
    expect(mapped.title).toBe(`${"t".repeat(254)}…`);
    expect([...mapped.description]).toHaveLength(2_000);
    expect(mapped.description).toBe(`${"d".repeat(1_999)}…`);
  });
});

describe("mirroredTitle and mirroredDescription", () => {
  it("keep text within the limit as it is", () => {
    expect(mirroredTitle("t".repeat(255))).toBe("t".repeat(255));
    expect(mirroredDescription("d".repeat(2_000))).toBe("d".repeat(2_000));
  });

  it("count characters, not UTF-16 units, so an emoji is never split", () => {
    const title = "😀".repeat(300);

    expect(mirroredTitle(title)).toBe(`${"😀".repeat(254)}…`);
  });
});

describe("readMondayBoardMapping", () => {
  it("falls back to a new board's status column and labels", () => {
    expect(
      readMondayBoardMapping({ MONDAY_API_TOKEN: "test-token", MONDAY_BOARD_ID: "1234567890" }),
    ).toEqual({
      boardId: "1234567890",
      statusColumn: "status",
      assigneeColumn: undefined,
      descriptionColumn: undefined,
      labels: { not_started: "Not started", working_on_it: "Working on it", done: "Done" },
    });
  });

  it("uses the configured columns and labels", () => {
    expect(
      readMondayBoardMapping({
        MONDAY_API_TOKEN: "test-token",
        MONDAY_BOARD_ID: "1234567890",
        MONDAY_STATUS_COLUMN_ID: "status_1",
        MONDAY_ASSIGNEE_COLUMN_ID: "text",
        MONDAY_DESCRIPTION_COLUMN_ID: "long_text",
        MONDAY_STATUS_LABEL_TODO: "Backlog",
        MONDAY_STATUS_LABEL_IN_PROGRESS: "Doing",
        MONDAY_STATUS_LABEL_DONE: "Shipped",
      }),
    ).toEqual({
      boardId: "1234567890",
      statusColumn: "status_1",
      assigneeColumn: "text",
      descriptionColumn: "long_text",
      labels: { not_started: "Backlog", working_on_it: "Doing", done: "Shipped" },
    });
  });
});

describe("mondayLabelToStatus", () => {
  it.each([
    ["Not started", "todo"],
    ["working on it", "in_progress"],
    [" DONE ", "done"],
  ])("maps the label %j to %s", (label, status) => {
    expect(mondayLabelToStatus(label, BOARD)).toBe(status);
  });

  it.each([["Stuck"], [""], [null]])("has no AgencyOS status for %j", (label) => {
    expect(mondayLabelToStatus(label, BOARD)).toBeUndefined();
  });

  it("matches the configured labels", () => {
    const board = { ...BOARD, labels: { not_started: "Backlog", working_on_it: "Doing", done: "Shipped" } };

    expect(mondayLabelToStatus("Shipped", board)).toBe("done");
    expect(mondayLabelToStatus("Done", board)).toBeUndefined();
  });
});

describe("mondayFieldChange", () => {
  const columnChange = (columnId: string, value?: unknown) => ({
    type: "update_column_value",
    columnId,
    value,
  });

  it("reads the label of a status change", () => {
    expect(
      mondayFieldChange(columnChange("status", { label: { index: 1, text: "Done" }, post_id: null }), BOARD),
    ).toEqual({ field: "status", label: "Done" });
  });

  it.each([null, {}, { label: null }, { label: { index: 1 } }])(
    "reads a status change without a label text (%j) as no label",
    (value) => {
      expect(mondayFieldChange(columnChange("status", value), BOARD)).toEqual({
        field: "status",
        label: null,
      });
    },
  );

  it("recognises the assignee, description and name columns", () => {
    expect(mondayFieldChange(columnChange("text"), BOARD)).toEqual({ field: "assignee" });
    expect(mondayFieldChange(columnChange("long_text"), BOARD)).toEqual({ field: "description" });
    expect(mondayFieldChange(columnChange("name"), BOARD)).toEqual({ field: "title" });
    expect(mondayFieldChange({ type: "update_name" }, BOARD)).toEqual({ field: "title" });
  });

  it("ignores columns and events AgencyOS does not mirror", () => {
    expect(mondayFieldChange(columnChange("date4"), BOARD)).toBeNull();
    expect(mondayFieldChange({ type: "create_pulse" }, BOARD)).toBeNull();
    expect(mondayFieldChange({ type: "update_column_value" }, BOARD)).toBeNull();
    expect(mondayFieldChange({ type: "create_update", columnId: "status" }, BOARD)).toBeNull();
  });

  it("ignores the assignee and description columns when they are not configured", () => {
    const board = { ...BOARD, assigneeColumn: undefined, descriptionColumn: undefined };

    expect(mondayFieldChange(columnChange("text"), board)).toBeNull();
    expect(mondayFieldChange(columnChange("long_text"), board)).toBeNull();
  });
});
