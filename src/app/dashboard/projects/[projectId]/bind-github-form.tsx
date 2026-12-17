"use client";

import { useActionState, useEffect, useId, useRef } from "react";
import { Button } from "@/components/ui/button";
import {
  bindGithubRepoAction,
  type GithubBindActionState,
} from "./actions";
import { keepValuesOnError, keptValue, type WithKeptValues } from "@/lib/forms/kept-values";

const initialState: WithKeptValues<GithubBindActionState> = {};

type BindGithubFormProps = {
  projectId: string;
  githubRepo?: string | null;
};

export const BindGithubForm = ({
  projectId,
  githubRepo,
}: BindGithubFormProps) => {
  const action = keepValuesOnError(bindGithubRepoAction.bind(null, projectId));
  const [state, formAction, pending] = useActionState(action, initialState);
  const inputId = useId();
  const errorId = useId();
  const repoRef = useRef<HTMLInputElement>(null);
  const submitRef = useRef<HTMLButtonElement>(null);

  // The button is disabled while the form is sent, which drops focus.
  useEffect(() => {
    if (state === initialState) return;
    (state.error ? repoRef : submitRef).current?.focus();
  }, [state]);

  return (
    <form action={formAction} className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end">
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <label htmlFor={inputId} className="text-sm text-slate-700">
          GitHub repo (owner/name)<span aria-hidden="true"> (required)</span>
        </label>
        <input
          ref={repoRef}
          id={inputId}
          name="githubRepo"
          defaultValue={keptValue(state, "githubRepo", githubRepo ?? "")}
          placeholder="owner/repo"
          className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
          required
          aria-invalid={state.invalid}
          aria-describedby={state.error ? errorId : undefined}
        />
      </div>
      <Button ref={submitRef} type="submit" disabled={pending}>
        {pending ? "Saving…" : "Bind GitHub repo"}
      </Button>
      {state.error ? (
        <p id={errorId} role="alert" className="text-sm text-red-700 sm:basis-full">
          {/* One field: what is wrong with it is said right under it, by name. */}
          {state.fieldErrors?.githubRepo ?? state.error}
        </p>
      ) : null}
    </form>
  );
};
