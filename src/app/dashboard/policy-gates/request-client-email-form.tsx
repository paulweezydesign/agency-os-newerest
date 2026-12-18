"use client";

import { useActionState, useEffect, useId, useRef } from "react";
import { Button } from "@/components/ui/button";
import { requestClientEmailGateAction, type ClientEmailActionState } from "./actions";
import { FieldError } from "@/components/forms/field-error";
import { fieldErrorProps, focusFirstInvalidField } from "@/lib/forms/field-errors";
import { keepValuesOnError, keptValue, type WithKeptValues } from "@/lib/forms/kept-values";

const initialState: WithKeptValues<ClientEmailActionState> = {};
const requestAction = keepValuesOnError(requestClientEmailGateAction);

export const RequestClientEmailForm = () => {
  const [state, action, pending] = useActionState(requestAction, initialState);
  const formId = useId();
  const formRef = useRef<HTMLFormElement>(null);

  // A refused field takes focus, so its message is read with it.
  useEffect(() => {
    if (state.fieldErrors) focusFirstInvalidField(formRef.current);
  }, [state]);

  return (
    <form ref={formRef} action={action} className="grid gap-3 md:grid-cols-2">
      <label className="grid gap-1 text-sm">
        <span className="text-slate-600">To<span aria-hidden="true"> (required)</span></span>
        <input
          name="to"
          {...fieldErrorProps(state, formId, "to")}
          defaultValue={keptValue(state, "to")}
          type="email"
          required
          autoComplete="off"
          className="rounded-md border border-slate-300 px-3 py-2"
        />
        <FieldError state={state} formId={formId} field="to" />
      </label>
      <label className="grid gap-1 text-sm">
        <span className="text-slate-600">Subject<span aria-hidden="true"> (required)</span></span>
        <input
          name="subject"
          {...fieldErrorProps(state, formId, "subject")}
          required
          defaultValue={keptValue(state, "subject", "AgencyOS update")}
          className="rounded-md border border-slate-300 px-3 py-2"
        />
        <FieldError state={state} formId={formId} field="subject" />
      </label>
      <label className="grid gap-1 text-sm md:col-span-2">
        <span className="text-slate-600">Body<span aria-hidden="true"> (required)</span></span>
        <textarea
          name="body"
          {...fieldErrorProps(state, formId, "body")}
          defaultValue={keptValue(state, "body")}
          required
          rows={3}
          className="rounded-md border border-slate-300 px-3 py-2"
        />
        <FieldError state={state} formId={formId} field="body" />
      </label>
      <div className="md:col-span-2">
        <Button
          type="submit"
          disabled={pending}
          focusableWhenDisabled
          className="aria-disabled:opacity-50"
        >
          {pending ? "Queuing…" : "Queue email for approval"}
        </Button>
        {state.error ? (
          <p role="alert" className="mt-2 text-sm text-red-700">{state.error}</p>
        ) : null}
        <div role="status" aria-live="polite">
          {state.success ? (
            <p className="mt-2 text-sm text-teal-800">{state.success}</p>
          ) : null}
        </div>
      </div>
    </form>
  );
};
