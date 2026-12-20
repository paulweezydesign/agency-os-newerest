"use client";

import { useActionState, useEffect, useId, useRef } from "react";
import { requestDepositAction, type DepositActionState } from "./actions";
import { keepValuesOnError, keptValue, type WithKeptValues } from "@/lib/forms/kept-values";

const initialState: WithKeptValues<DepositActionState> = {};

type DepositAction = (prev: DepositActionState, formData: FormData) => Promise<DepositActionState>;

const newRequestKey = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

/**
 * Sends the form's request key with each submit. It stays the same until a
 * Deposit is requested, so a submit retried after a failure, such as an
 * answer lost on the way back, gets the gate an earlier try stored instead
 * of storing a second one.
 */
export const withRequestKey = (action: DepositAction, key: { current: string | null }): DepositAction =>
  async (prev, formData) => {
    key.current ??= newRequestKey();
    formData.set("requestKey", key.current);
    const next = await action(prev, formData);
    if (next.success) key.current = null;
    return next;
  };

type RequestDepositFormProps = {
  projectId: string;
};

export const RequestDepositForm = ({ projectId }: RequestDepositFormProps) => {
  const requestKey = useRef<string | null>(null);
  const action = keepValuesOnError(withRequestKey(requestDepositAction.bind(null, projectId), requestKey));
  const [state, formAction, pending] = useActionState(action, initialState);
  const messageId = useId();
  const amountRef = useRef<HTMLInputElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);

  // The button is disabled while the form is sent, which drops focus.
  useEffect(() => {
    if (state === initialState) return;
    (state.error ? amountRef : submitRef).current?.focus();
  }, [state]);

  return (
    <form action={formAction} className="mt-4 flex flex-wrap items-end gap-3">
      <label className="flex flex-col gap-1 text-sm text-slate-700">
        <span>
          Deposit amount (USD)<span aria-hidden="true"> (required)</span>
        </span>
        <input
          ref={amountRef}
          className="rounded-md border border-slate-300 px-3 py-2"
          name="amount"
          defaultValue={keptValue(state, "amount")}
          type="number"
          min="0.01"
          // The most Stripe can charge (STRIPE_MAX_AMOUNT_CENTS), pinned by the form's test.
          max="9999999999.99"
          step="0.01"
          required
          aria-invalid={state.invalid}
          aria-describedby={state.error || state.success ? messageId : undefined}
        />
      </label>
      <button
        ref={submitRef}
        className="rounded-md bg-teal-800 px-4 py-2 text-sm font-medium text-white hover:bg-teal-700 disabled:opacity-60"
        disabled={pending}
        type="submit"
      >
        {pending ? "Requesting…" : "Request deposit"}
      </button>
      {state.error ? (
        <p id={messageId} role="alert" className="basis-full text-sm text-red-700">
          {state.error}
        </p>
      ) : state.success ? (
        <p id={messageId} role="status" className="basis-full text-sm text-teal-800">
          {state.success}
        </p>
      ) : null}
    </form>
  );
};
