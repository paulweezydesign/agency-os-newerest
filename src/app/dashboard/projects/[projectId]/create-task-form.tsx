"use client";

import { useActionState, useEffect, useId, useRef } from "react";
import { createTaskAction, type TaskActionState } from "./actions";
import { FieldError } from "@/components/forms/field-error";
import { fieldErrorProps, focusFirstInvalidField } from "@/lib/forms/field-errors";
import { keepValuesOnError, keptValue, type WithKeptValues } from "@/lib/forms/kept-values";

const initialState: WithKeptValues<TaskActionState> = {};

type CreateTaskFormProps = {
  projectId: string;
};

export const CreateTaskForm = ({ projectId }: CreateTaskFormProps) => {
  const action = keepValuesOnError(createTaskAction.bind(null, projectId));
  const [state, formAction, pending] = useActionState(action, initialState);
  const errorId = useId();
  const formId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);

  // The button is disabled while the form is sent, which drops focus.
  useEffect(() => {
    if (state === initialState) return;
    // A refused field takes focus, so its message is read; otherwise the button gets it back.
    if (!focusFirstInvalidField(formRef.current)) submitRef.current?.focus();
  }, [state]);

  return (
    <form ref={formRef} action={formAction} className="grid gap-3">
      <label className="flex flex-col gap-1 text-sm text-slate-700">
        <span>
          Title<span aria-hidden="true"> (required)</span>
        </span>
        <input
          className="rounded-md border border-slate-300 px-3 py-2"
          name="title"
          {...fieldErrorProps(state, formId, "title")}
          defaultValue={keptValue(state, "title")}
          required
        />
        <FieldError state={state} formId={formId} field="title" />
      </label>
      <label className="flex flex-col gap-1 text-sm text-slate-700">
        Description
        <textarea
          className="rounded-md border border-slate-300 px-3 py-2"
          name="description"
          {...fieldErrorProps(state, formId, "description")}
          defaultValue={keptValue(state, "description")}
          rows={2}
        />
        <FieldError state={state} formId={formId} field="description" />
      </label>
      <label className="flex flex-col gap-1 text-sm text-slate-700">
        Assignee
        <input
          className="rounded-md border border-slate-300 px-3 py-2"
          name="assignee"
          {...fieldErrorProps(state, formId, "assignee")}
          defaultValue={keptValue(state, "assignee")}
          placeholder="optional@agency.test"
        />
        <FieldError state={state} formId={formId} field="assignee" />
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
