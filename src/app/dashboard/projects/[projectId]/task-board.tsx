"use client";

import { useEffect, useId, useRef } from "react";
import { updateTaskStatusAction } from "./actions";
import type { Task } from "@/lib/tasks/schemas";

type TaskBoardProps = {
  projectId: string;
  tasks: Task[];
};

const columns = [
  { status: "todo" as const, label: "To do" },
  { status: "in_progress" as const, label: "In progress" },
  { status: "done" as const, label: "Done" },
];

export const TaskBoard = ({ projectId, tasks }: TaskBoardProps) => {
  const boardId = useId();
  const moved = useRef<{ id: string; status: Task["status"] } | null>(null);

  // A moved Task is drawn again in its new column, so its button goes away:
  // focus follows the Task there.
  useEffect(() => {
    const target = moved.current;
    if (!target) return;
    if (tasks.find((task) => task.id === target.id)?.status !== target.status) {
      return;
    }
    moved.current = null;
    document.getElementById(`${boardId}-task-${target.id}`)?.focus();
  }, [tasks, boardId]);

  return (
    <div className="grid gap-4 md:grid-cols-3">
      {columns.map((column) => {
        const columnTasks = tasks.filter(
          (task) => task.status === column.status,
        );
        const headingId = `${boardId}-${column.status}`;

        return (
          <section
            key={column.status}
            aria-labelledby={headingId}
            className="rounded-xl border border-slate-200 bg-slate-50 p-4"
          >
            <h3
              id={headingId}
              className="text-sm font-medium uppercase tracking-wide text-slate-600"
            >
              {column.label}
            </h3>
            <ul className="mt-3 space-y-3">
              {columnTasks.length === 0 ? (
                <li className="text-xs text-slate-500">No tasks</li>
              ) : (
                columnTasks.map((task) => (
                  <li
                    key={task.id}
                    className="rounded-lg border border-slate-200 bg-white p-3 shadow-sm"
                  >
                    <h4
                      id={`${boardId}-task-${task.id}`}
                      tabIndex={-1}
                      aria-describedby={headingId}
                      className="font-medium text-slate-900 wrap-anywhere"
                    >
                      {task.title}
                    </h4>
                    {task.description ? (
                      <p className="mt-1 text-xs text-slate-600 wrap-anywhere">
                        {task.description}
                      </p>
                    ) : null}
                    <p className="mt-1 text-xs text-slate-500 wrap-anywhere">
                      Assignee: {task.assignee ?? "Unassigned"}
                    </p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      {columns
                        .filter((item) => item.status !== task.status)
                        .map((item) => (
                          <form
                            key={item.status}
                            action={async () => {
                              moved.current = { id: task.id, status: item.status };
                              await updateTaskStatusAction(
                                projectId,
                                task.id,
                                item.status,
                              );
                            }}
                          >
                            <button
                              className="rounded border border-slate-300 px-2 py-1 text-xs text-slate-700 hover:bg-slate-50"
                              type="submit"
                            >
                              Move to {item.label}
                              <span className="sr-only">: {task.title}</span>
                            </button>
                          </form>
                        ))}
                    </div>
                  </li>
                ))
              )}
            </ul>
          </section>
        );
      })}
    </div>
  );
};
