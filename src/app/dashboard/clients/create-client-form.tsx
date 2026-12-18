"use client";

import { useActionState, useEffect, useId, useRef } from "react";
import {
  createClientAction,
  type CreateClientActionState,
} from "./actions";
import { FieldError } from "@/components/forms/field-error";
import { fieldErrorProps, focusFirstInvalidField } from "@/lib/forms/field-errors";
import { keepValuesOnError, keptValue, type WithKeptValues } from "@/lib/forms/kept-values";

const initialState: WithKeptValues<CreateClientActionState> = {};
const action = keepValuesOnError(createClientAction);

export const CreateClientForm = () => {
  const [state, formAction, pending] = useActionState(action, initialState);
  const errorId = useId();
  const formId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);

  // The fields and the button are disabled while the form is sent, which drops focus.
  useEffect(() => {
    if (state.error && !focusFirstInvalidField(formRef.current)) submitRef.current?.focus();
  }, [state]);

  return (
    <form
      ref={formRef}
      action={formAction}
      className="flex flex-col gap-3 sm:flex-row sm:flex-wrap"
    >
      <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm text-slate-700">
        <span>
          Client name<span aria-hidden="true"> (required)</span>
        </span>
        <input
          className="rounded-md border border-slate-300 px-3 py-2"
          name="name"
          {...fieldErrorProps(state, formId, "name")}
          defaultValue={keptValue(state, "name")}
          type="text"
          placeholder="Acme Co"
          required
          disabled={pending}
        />
        <FieldError state={state} formId={formId} field="name" />
      </label>
      <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm text-slate-700">
        Contact email (optional)
        <input
          className="rounded-md border border-slate-300 px-3 py-2"
          name="contactEmail"
          {...fieldErrorProps(state, formId, "contactEmail")}
          defaultValue={keptValue(state, "contactEmail")}
          type="email"
          placeholder="lead@example.com"
          disabled={pending}
        />
        <FieldError state={state} formId={formId} field="contactEmail" />
      </label>
      <div className="flex items-end">
        <button
          ref={submitRef}
          className="rounded-md bg-teal-800 px-4 py-2 text-sm font-medium text-white hover:bg-teal-700 disabled:opacity-60"
          type="submit"
          disabled={pending}
          aria-describedby={state.error ? errorId : undefined}
        >
          {pending ? "Creating…" : "Create client"}
        </button>
      </div>
      {state.error ? (
        <p id={errorId} role="alert" className="basis-full text-sm text-red-700">
          {state.error}
        </p>
      ) : null}
    </form>
  );
};
