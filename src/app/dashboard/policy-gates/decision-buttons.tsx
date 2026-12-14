"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { decidePolicyGateAction } from "./actions";

type PolicyGateDecisionButtonsProps = {
  gateId: string;
  /** Says which gate the buttons act on, read after "Approve", "Deny" or "Recover dry run". */
  gateName: string;
  recovery?: boolean;
  /** Id of the text that says what approving will do, read with the Approve button. */
  describedBy?: string;
};

export const PolicyGateDecisionButtons = ({
  gateId,
  gateName,
  recovery = false,
  describedBy,
}: PolicyGateDecisionButtonsProps) => {
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const answered = useRef(false);

  // A decision that changes the queue re-renders the gate without these buttons,
  // often in the other list. Focus then goes to the gate's card, which says the outcome.
  useEffect(
    () => () => {
      if (answered.current) document.getElementById(`gate-${gateId}`)?.focus();
    },
    [gateId],
  );

  const onDecide = (decision: "approve" | "deny" | "recover") => {
    setMessage(null);
    setError(null);
    startTransition(async () => {
      const result = await decidePolicyGateAction(gateId, decision);
      answered.current = true;
      if (result.error) {
        setError(result.error);
        return;
      }
      setMessage(result.success ?? "Updated.");
    });
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          disabled={pending}
          focusableWhenDisabled
          className="aria-disabled:opacity-50"
          aria-describedby={describedBy}
          onClick={() => onDecide(recovery ? "recover" : "approve")}
        >
          {recovery ? "Recover dry run" : "Approve"}
          <span className="sr-only">{` ${gateName}`}</span>
        </Button>
        {recovery ? null : (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={pending}
            focusableWhenDisabled
            className="aria-disabled:opacity-50"
            onClick={() => onDecide("deny")}
          >
            Deny
            <span className="sr-only">{` ${gateName}`}</span>
          </Button>
        )}
      </div>
      {error ? <p role="alert" className="text-sm text-red-700">{error}</p> : null}
      <div role="status" aria-live="polite">
        {message ? <p className="text-sm text-teal-800">{message}</p> : null}
      </div>
    </div>
  );
};
