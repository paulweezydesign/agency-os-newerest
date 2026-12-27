"use client";

import { useActionState, useEffect, useId, useRef, useState } from "react";
import { FieldError } from "@/components/forms/field-error";
import { fieldErrorProps, focusFirstInvalidField } from "@/lib/forms/field-errors";
import { keepValuesOnError, type WithKeptValues } from "@/lib/forms/kept-values";
import { MAX_BRIEF_SOURCE_LENGTH, MAX_BRIEF_UPLOAD_BYTES } from "@/lib/project-artifacts/schemas";
import { generateStructuredBriefAction, type StructuredBriefActionState } from "./actions";
import { readBriefUpload } from "./brief-upload";

const initialState: WithKeptValues<StructuredBriefActionState> = {};

export const StructuredIntakeForm = ({ projectId }: { projectId: string }) => {
  const action = keepValuesOnError(generateStructuredBriefAction.bind(null, projectId));
  const [state, formAction, pending] = useActionState(action, initialState);
  const [source, setSource] = useState("");
  const [uploadError, setUploadError] = useState<string | null>(null);
  const errorId = useId();
  const formId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (state === initialState) return;
    if (state.success) {
      setSource("");
      setUploadError(null);
      if (fileRef.current) fileRef.current.value = "";
    }
    if (!focusFirstInvalidField(formRef.current)) submitRef.current?.focus();
  }, [state]);

  const upload = async (file: File | undefined) => {
    if (!file) return;
    try {
      const text = await readBriefUpload(file);
      setSource(text);
      setUploadError(null);
    } catch (error) {
      setUploadError(error instanceof Error ? error.message : "The file could not be read.");
    }
  };

  return (
    <div className="min-w-0 rounded-lg border border-teal-200 bg-teal-50/40 p-4">
      <h3 className="font-medium text-slate-900">Structured intake</h3>
      <p className="mt-1 text-sm text-slate-600">
        Turn a client request, notes, or an uploaded text/Markdown brief into six
        editable sections. Generation saves a draft for your review.
      </p>
      <form ref={formRef} action={formAction} className="mt-4 grid min-w-0 gap-3">
        <label className="flex min-w-0 flex-col gap-1 text-sm text-slate-700">
          Upload a brief (optional)
          <input
            ref={fileRef}
            className="block w-full min-w-0 max-w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-xs file:mr-2 file:rounded file:border-0 file:bg-slate-100 file:px-2 file:py-1"
            type="file"
            accept=".txt,.md,.markdown,text/plain,text/markdown"
            onChange={(event) => void upload(event.target.files?.[0])}
          />
        </label>
        <p className="text-xs text-slate-500">
          Text or Markdown up to {MAX_BRIEF_UPLOAD_BYTES.toLocaleString()} bytes.
          The file text is placed below for you to review.
        </p>
        {uploadError ? <p role="alert" className="text-sm text-red-700">{uploadError}</p> : null}
        <label className="flex min-w-0 flex-col gap-1 text-sm text-slate-700">
          <span>Client request or notes<span aria-hidden="true"> (required)</span></span>
          <textarea
            className="w-full min-w-0 rounded-md border border-slate-300 bg-white px-3 py-2"
            name="source"
            value={source}
            onChange={(event) => setSource(event.target.value)}
            {...fieldErrorProps(state, formId, "source")}
            maxLength={MAX_BRIEF_SOURCE_LENGTH}
            required
            rows={8}
          />
        </label>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <FieldError state={state} formId={formId} field="source" />
          <span className="ml-auto text-xs text-slate-500">
            {source.length.toLocaleString()} / {MAX_BRIEF_SOURCE_LENGTH.toLocaleString()}
          </span>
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
          {pending ? "Generating…" : "Generate structured brief"}
        </button>
      </form>
    </div>
  );
};
