"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { requestClientEmailGateAction } from "./actions";
import type { PolicyGateActionState } from "./gate-display";
import { keepValuesOnError, keptValue, type WithKeptValues } from "@/lib/forms/kept-values";

const initialState: WithKeptValues<PolicyGateActionState> = {};
const requestAction = keepValuesOnError(requestClientEmailGateAction);

export const RequestClientEmailForm = () => {
  const [state, action, pending] = useActionState(requestAction, initialState);

  return (
    <form action={action} className="grid gap-3 md:grid-cols-2">
      <label className="grid gap-1 text-sm">
        <span className="text-slate-600">To<span aria-hidden="true"> (required)</span></span>
        <input
          name="to"
          defaultValue={keptValue(state, "to")}
          type="email"
          required
          autoComplete="off"
          className="rounded-md border border-slate-300 px-3 py-2"
        />
      </label>
      <label className="grid gap-1 text-sm">
        <span className="text-slate-600">Subject<span aria-hidden="true"> (required)</span></span>
        <input
          name="subject"
          required
          defaultValue={keptValue(state, "subject", "AgencyOS update")}
          className="rounded-md border border-slate-300 px-3 py-2"
        />
      </label>
      <label className="grid gap-1 text-sm md:col-span-2">
        <span className="text-slate-600">Body<span aria-hidden="true"> (required)</span></span>
        <textarea
          name="body"
          defaultValue={keptValue(state, "body")}
          required
          rows={3}
          className="rounded-md border border-slate-300 px-3 py-2"
        />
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
