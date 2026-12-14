"use client";

import { useActionState, useEffect, useId, useRef } from "react";
import { createTaskAction, type TaskActionState } from "./actions";
import { keepValuesOnError, keptValue, type WithKeptValues } from "@/lib/forms/kept-values";

const initialState: WithKeptValues<TaskActionState> = {};

type CreateTaskFormProps = {
  projectId: string;
};

export const CreateTaskForm = ({ projectId }: CreateTaskFormProps) => {
  const action = keepValuesOnError(createTaskAction.bind(null, projectId));
  const [state, formAction, pending] = useActionState(action, initialState);
  const errorId = useId();
  const submitRef = useRef<HTMLButtonElement>(null);

  // The button is disabled while the form is sent, which drops focus.
  useEffect(() => {
    if (state !== initialState) submitRef.current?.focus();
  }, [state]);

  return (
    <form action={formAction} className="grid gap-3">
      <label className="flex flex-col gap-1 text-sm text-slate-700">
        <span>
          Title<span aria-hidden="true"> (required)</span>
        </span>
        <input
          className="rounded-md border border-slate-300 px-3 py-2"
          name="title"
          defaultValue={keptValue(state, "title")}
          required
        />
      </label>
      <label className="flex flex-col gap-1 text-sm text-slate-700">
        Description
        <textarea
          className="rounded-md border border-slate-300 px-3 py-2"
          name="description"
          defaultValue={keptValue(state, "description")}
          rows={2}
        />
      </label>
      <label className="flex flex-col gap-1 text-sm text-slate-700">
        Assignee
        <input
          className="rounded-md border border-slate-300 px-3 py-2"
          name="assignee"
          defaultValue={keptValue(state, "assignee")}
          placeholder="optional@agency.test"
        />
      </label>
      {state.error ? (
        <p id={errorId} role="alert" className="text-sm text-red-700">
          {state.error}
        </p>
      ) : null}
      <button
        ref={submitRef}
        aria-describedby={state.error ? errorId : undefined}
        className="w-fit rounded-md bg-teal-800 px-4 py-2 text-sm font-medium text-white hover:bg-teal-700 disabled:opacity-60"
        disabled={pending}
        type="submit"
      >
        {pending ? "Creating…" : "Add task"}
      </button>
    </form>
  );
};
