"use client";

import { useActionState, useEffect, useId, useRef } from "react";
import { FieldError } from "@/components/forms/field-error";
import { fieldErrorProps, focusFirstInvalidField } from "@/lib/forms/field-errors";
import { keepValuesOnError, keptValue, type WithKeptValues } from "@/lib/forms/kept-values";
import { STRUCTURED_BRIEF_SECTIONS, type StructuredBrief } from "@/lib/project-artifacts/schemas";
import { updateStructuredBriefAction, type StructuredBriefActionState } from "./actions";

const initialState: WithKeptValues<StructuredBriefActionState> = {};

type StructuredBriefEditorProps = {
  projectId: string;
  artifactId: string;
  title: string;
  brief: StructuredBrief;
};

export const StructuredBriefEditor = ({ projectId, artifactId, title, brief }: StructuredBriefEditorProps) => {
  const action = keepValuesOnError(
    updateStructuredBriefAction.bind(null, projectId, artifactId),
  );
  const [state, formAction, pending] = useActionState(action, initialState);
  const errorId = useId();
  const formId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (state === initialState) return;
    if (!focusFirstInvalidField(formRef.current)) submitRef.current?.focus();
  }, [state]);

  return (
    <form ref={formRef} action={formAction} className="grid min-w-0 gap-4">
      <label className="flex min-w-0 flex-col gap-1 text-sm text-slate-700">
        Brief title
        <input
          className="w-full min-w-0 rounded-md border border-slate-300 px-3 py-2"
          name="title"
          defaultValue={keptValue(state, "title", title)}
          {...fieldErrorProps(state, formId, "title")}
          required
        />
        <FieldError state={state} formId={formId} field="title" />
      </label>
      <div className="grid gap-4 md:grid-cols-2">
        {STRUCTURED_BRIEF_SECTIONS.map(({ key, label }) => (
          <label key={key} className="flex min-w-0 flex-col gap-1 text-sm text-slate-700">
            {label} — one item per line
            <textarea
              className="w-full min-w-0 rounded-md border border-slate-300 px-3 py-2"
              name={key}
              defaultValue={keptValue(state, key, brief[key].join("\n"))}
              {...fieldErrorProps(state, formId, key)}
              rows={Math.min(8, Math.max(3, brief[key].length + 1))}
            />
            <FieldError state={state} formId={formId} field={key} />
          </label>
        ))}
      </div>
      {state.error ? (
        <p id={errorId} role="alert" className="text-sm text-red-700">{state.error}</p>
      ) : null}
      {state.success ? (
        <p role="status" className="text-sm text-teal-800">{state.success}</p>
      ) : null}
      <button
        ref={submitRef}
        aria-describedby={state.error ? errorId : undefined}
        className="w-fit rounded-md bg-teal-800 px-4 py-2 text-sm font-medium text-white hover:bg-teal-700 disabled:opacity-60"
        disabled={pending}
        type="submit"
      >
        {pending ? "Saving…" : "Save structured brief"}
      </button>
    </form>
  );
};
