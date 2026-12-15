"use client";

import { useActionState, useEffect, useId, useRef } from "react";
import {
  createProjectAction,
  type CreateProjectActionState,
} from "./actions";
import { keepValuesOnError, keptValue, type WithKeptValues } from "@/lib/forms/kept-values";

const initialState: WithKeptValues<CreateProjectActionState> = {};

type CreateProjectFormProps = {
  clientId: string;
};

export const CreateProjectForm = ({ clientId }: CreateProjectFormProps) => {
  const action = keepValuesOnError(createProjectAction.bind(null, clientId));
  const [state, formAction, pending] = useActionState(action, initialState);
  const errorId = useId();
  const submitRef = useRef<HTMLButtonElement>(null);

  // The button is disabled while the form is sent, which drops focus.
  useEffect(() => {
    if (state.error) submitRef.current?.focus();
  }, [state]);

  return (
    <form action={formAction} className="grid gap-3 md:grid-cols-2">
      <label className="flex flex-col gap-1 text-sm text-slate-700 md:col-span-2">
        <span>
          Name<span aria-hidden="true"> (required)</span>
        </span>
        <input
          className="rounded-md border border-slate-300 px-3 py-2"
          name="name"
          defaultValue={keptValue(state, "name")}
          required
        />
      </label>
      <label className="flex flex-col gap-1 text-sm text-slate-700">
        <span>
          Budget<span aria-hidden="true"> (required)</span>
        </span>
        <input
          className="rounded-md border border-slate-300 px-3 py-2"
          name="budget"
          defaultValue={keptValue(state, "budget")}
          type="number"
          min={0}
          step="0.01"
          required
        />
      </label>
      <div className="grid grid-cols-2 gap-3">
        <label className="flex flex-col gap-1 text-sm text-slate-700">
          <span>
            Timeline start<span aria-hidden="true"> (required)</span>
          </span>
          <input
            className="rounded-md border border-slate-300 px-3 py-2"
            name="timelineStart"
            defaultValue={keptValue(state, "timelineStart")}
            type="date"
            required
          />
        </label>
        <label className="flex flex-col gap-1 text-sm text-slate-700">
          <span>
            Timeline end<span aria-hidden="true"> (required)</span>
          </span>
          <input
            className="rounded-md border border-slate-300 px-3 py-2"
            name="timelineEnd"
            defaultValue={keptValue(state, "timelineEnd")}
            type="date"
            required
          />
        </label>
      </div>
      {state.error ? (
        <p id={errorId} role="alert" className="text-sm text-red-700 md:col-span-2">
          {state.error}
        </p>
      ) : null}
      <div className="md:col-span-2">
        <button
          ref={submitRef}
          className="rounded-md bg-teal-800 px-4 py-2 text-sm font-medium text-white hover:bg-teal-700 disabled:opacity-60"
          disabled={pending}
          aria-describedby={state.error ? errorId : undefined}
          type="submit"
        >
          {pending ? "Creating…" : "Create project"}
        </button>
      </div>
    </form>
  );
};
