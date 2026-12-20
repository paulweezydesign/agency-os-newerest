import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Task } from "@/lib/tasks/schemas";
import type { TaskActionState } from "./actions";

type Move = Pick<Task, "id" | "status">;
type MoveAction = (prev: TaskActionState, move: Move) => Promise<TaskActionState>;

const mocks = vi.hoisted(() => ({
  // What the board hands useActionState, so a test can move a Task through it.
  move: undefined as MoveAction | undefined,
  // What the last move answered, for the board to draw.
  state: undefined as TaskActionState | undefined,
  // What useActionState hands the board to start a move.
  dispatch: vi.fn(),
}));

vi.mock("./actions", () => ({ updateTaskStatusAction: vi.fn() }));
vi.mock("react", async (importActual) => ({
  ...(await importActual<typeof import("react")>()),
  useActionState: (action: MoveAction, initial: TaskActionState) => {
    mocks.move = action;
    return [mocks.state ?? initial, mocks.dispatch, false];
  },
}));

import { updateTaskStatusAction } from "./actions";
import { TaskBoard } from "./task-board";

const KEPT = "The change was saved, but the audit log could not be written. Tell an administrator before repeating it.";

const draft: Task = {
  id: "task-1",
  tenantId: "tenant-default",
  projectId: "project-1",
  title: "Draft",
  description: "",
  status: "todo",
  assignee: null,
  mondayItemId: null,
  linearIssueId: null,
  createdAt: "2026-12-19T10:00:00.000Z",
  updatedAt: "2026-12-19T10:00:00.000Z",
};

const render = (tasks: Task[]) =>
  renderToStaticMarkup(createElement(TaskBoard, { projectId: "project-1", tasks }));

type FormElement = ReactElement<{ action: () => void; children: ReactNode }>;

const formsIn = (node: ReactNode): FormElement[] => {
  if (Array.isArray(node)) return node.flatMap(formsIn);
  if (!isValidElement<{ children?: ReactNode }>(node)) return [];
  return node.type === "form" ? [node as FormElement] : formsIn(node.props.children);
};

/** Each Move button's form action, by the name a screen reader gives the button. */
const moveButtons = (tasks: Task[]) => {
  let board: ReactNode = null;
  // Calls the board inside a component, so its hooks run, and keeps what it draws.
  const Board = () => {
    board = TaskBoard({ projectId: "project-1", tasks });
    return null;
  };
  renderToStaticMarkup(createElement(Board));
  return new Map(
    formsIn(board).map((form) => [renderToStaticMarkup(form.props.children).replace(/<[^>]*>/g, ""), form.props.action]),
  );
};

describe("moving a Task on the board", () => {
  afterEach(() => {
    mocks.state = undefined;
    mocks.dispatch.mockReset();
    vi.mocked(updateTaskStatusAction).mockReset();
  });

  it("moves the Task of the button pressed to the column the button names", () => {
    const review: Task = { ...draft, id: "task-2", title: "Review", status: "in_progress" };
    const buttons = moveButtons([draft, review]);

    buttons.get("Move to Done: Review")!();

    expect([...buttons.keys()]).toEqual([
      "Move to In progress: Draft",
      "Move to Done: Draft",
      "Move to To do: Review",
      "Move to Done: Review",
    ]);
    expect(mocks.dispatch.mock.calls).toEqual([[{ id: review.id, status: "done" }]]);
  });

  it("shows the message a move answers as an alert", async () => {
    vi.mocked(updateTaskStatusAction).mockResolvedValueOnce({ error: KEPT });
    render([draft]);

    mocks.state = await mocks.move!({}, { id: draft.id, status: "done" });

    expect(updateTaskStatusAction).toHaveBeenCalledWith("project-1", draft.id, "done");
    expect(render([{ ...draft, status: "done" }])).toMatch(
      /role="alert"[^>]*>The change was saved, but the audit log could not be written\. Tell an administrator before repeating it\.</,
    );
  });

  it("clears the message when the next move answers nothing", async () => {
    vi.mocked(updateTaskStatusAction).mockResolvedValueOnce(undefined);
    mocks.state = { error: KEPT };
    expect(render([draft])).toContain('role="alert"');

    mocks.state = await mocks.move!(mocks.state, { id: draft.id, status: "in_progress" });

    expect(render([{ ...draft, status: "in_progress" }])).not.toContain('role="alert"');
  });
});
