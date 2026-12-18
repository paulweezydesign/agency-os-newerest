"use client";

import { useActionState, useEffect, useId, useRef } from "react";
import { createArtifactAction, type ArtifactActionState } from "./actions";
import { FieldError } from "@/components/forms/field-error";
import { fieldErrorProps, focusFirstInvalidField } from "@/lib/forms/field-errors";
import { keepValuesOnError, keptValue, type WithKeptValues } from "@/lib/forms/kept-values";

const initialState: WithKeptValues<ArtifactActionState> = {};

type CreateArtifactFormProps = {
  projectId: string;
};

export const CreateArtifactForm = ({ projectId }: CreateArtifactFormProps) => {
  const action = keepValuesOnError(createArtifactAction.bind(null, projectId));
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
        Kind
        {/* React does not update a select's default after it mounts, so the key remounts it with the kept kind. */}
        <select
          key={keptValue(state, "kind", "brief")}
          className="rounded-md border border-slate-300 px-3 py-2"
          defaultValue={keptValue(state, "kind", "brief")}
          name="kind"
          {...fieldErrorProps(state, formId, "kind")}
          required
        >
          <option value="brief">Project brief</option>
          <option value="sow">SOW</option>
          <option value="mvp_scaffold">MVP scaffold</option>
        </select>
        <FieldError state={state} formId={formId} field="kind" />
      </label>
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
        <span>
          Body<span aria-hidden="true"> (required)</span>
        </span>
        <textarea
          className="rounded-md border border-slate-300 px-3 py-2"
          name="body"
          {...fieldErrorProps(state, formId, "body")}
          defaultValue={keptValue(state, "body")}
          required
          rows={4}
        />
        <FieldError state={state} formId={formId} field="body" />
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
        {pending ? "Saving…" : "Create artifact"}
      </button>
    </form>
  );
};
