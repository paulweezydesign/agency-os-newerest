"use client";

import { useActionState, useEffect, useId, useRef } from "react";
import { recordProjectSpendAction, type SpendActionState } from "./actions";
import { keepValuesOnError, keptValue, type WithKeptValues } from "@/lib/forms/kept-values";

const initialState: WithKeptValues<SpendActionState> = {};

type RecordSpendFormProps = {
  projectId: string;
};

export const RecordSpendForm = ({ projectId }: RecordSpendFormProps) => {
  const action = keepValuesOnError(recordProjectSpendAction.bind(null, projectId));
  const [state, formAction, pending] = useActionState(action, initialState);
  const errorId = useId();
  const amountRef = useRef<HTMLInputElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);

  // The button is disabled while the form is sent, which drops focus.
  useEffect(() => {
    if (state === initialState) return;
    (state.error ? amountRef : submitRef).current?.focus();
  }, [state]);

  return (
    <form action={formAction} className="flex flex-wrap items-end gap-3">
      <label className="flex flex-col gap-1 text-sm text-slate-700">
        <span>
          Record spend<span aria-hidden="true"> (required)</span>
        </span>
        <input
          ref={amountRef}
          className="rounded-md border border-slate-300 px-3 py-2"
          name="amount"
          defaultValue={keptValue(state, "amount")}
          type="number"
          min="0.01"
          step="0.01"
          required
          aria-invalid={state.invalid}
          aria-describedby={state.error ? errorId : undefined}
        />
      </label>
      <button
        ref={submitRef}
        className="rounded-md bg-teal-800 px-4 py-2 text-sm font-medium text-white hover:bg-teal-700 disabled:opacity-60"
        disabled={pending}
        type="submit"
      >
        {pending ? "Recording…" : "Add spend"}
      </button>
      {state.error ? (
        <p id={errorId} role="alert" className="basis-full text-sm text-red-700">
          {/* One field: what is wrong with it is said right under it, by name. */}
          {state.fieldErrors?.amount ?? state.error}
        </p>
      ) : null}
    </form>
  );
};
