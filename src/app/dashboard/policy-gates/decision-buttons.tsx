"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { decidePolicyGateAction } from "./actions";

type PolicyGateDecisionButtonsProps = {
  gateId: string;
  recovery?: boolean;
  /** Id of the text that says what approving will do, read with the Approve button. */
  describedBy?: string;
};

export const PolicyGateDecisionButtons = ({
  gateId,
  recovery = false,
  describedBy,
}: PolicyGateDecisionButtonsProps) => {
  const [pending, startTransition] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const onDecide = (decision: "approve" | "deny" | "recover") => {
    setMessage(null);
    setError(null);
    startTransition(async () => {
      const result = await decidePolicyGateAction(gateId, decision);
      if (result.error) {
        setError(result.error);
        return;
      }
      setMessage(result.success ?? "Updated.");
    });
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex gap-2">
        <Button
          type="button"
          size="sm"
          disabled={pending}
          aria-describedby={describedBy}
          onClick={() => onDecide(recovery ? "recover" : "approve")}
        >
          {recovery ? "Recover dry run" : "Approve"}
        </Button>
        {recovery ? null : (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={() => onDecide("deny")}
          >
            Deny
          </Button>
        )}
      </div>
      <div role="status" aria-live="polite">
        {error ? <p className="text-sm text-red-700">{error}</p> : null}
        {message ? <p className="text-sm text-teal-800">{message}</p> : null}
      </div>
    </div>
  );
};
