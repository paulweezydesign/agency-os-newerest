"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { sendSowAction, type SowSendActionState } from "./actions";

type SendSowButtonProps = {
  projectId: string;
  artifactId: string;
  artifactTitle: string;
};

export const SendSowButton = ({
  projectId,
  artifactId,
  artifactTitle,
}: SendSowButtonProps) => {
  const [pending, startTransition] = useTransition();
  const [outcome, setOutcome] = useState<SowSendActionState>({});

  return (
    <div className="flex max-w-xs flex-col items-end gap-2">
      <button
        className="rounded-md border border-teal-800 px-3 py-1.5 text-sm font-medium text-teal-900 hover:bg-teal-50 aria-disabled:opacity-60"
        aria-disabled={pending}
        type="button"
        onClick={() => {
          // The button stays focusable while queuing, so it ignores repeat presses instead.
          if (pending) return;
          setOutcome({});
          startTransition(async () => {
            setOutcome(await sendSowAction(projectId, artifactId));
          });
        }}
      >
        {pending ? "Queuing…" : "Send to Client (policy gate)"}
        <span className="sr-only">: {artifactTitle}</span>
      </button>
      <div role="status" aria-live="polite" className="text-right">
        {outcome.error ? (
          <p className="text-sm text-red-700">{outcome.error}</p>
        ) : null}
        {outcome.success ? (
          <p className="text-sm text-teal-800">
            {outcome.success}{" "}
            <Link className="underline" href="/dashboard/policy-gates">
              Review in Policy gates
            </Link>
          </p>
        ) : null}
      </div>
    </div>
  );
};
