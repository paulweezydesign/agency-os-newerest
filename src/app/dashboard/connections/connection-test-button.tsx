"use client";

import { useId, useState } from "react";
import { Button } from "@/components/ui/button";

type CheckOutcome = { ok: boolean; text: string };

export const describeCheckResponse = (
  ok: boolean,
  body: unknown,
): CheckOutcome => {
  const record =
    typeof body === "object" && body !== null
      ? (body as Record<string, unknown>)
      : {};
  if (ok && typeof record.account === "string") {
    return { ok: true, text: `Connected: ${record.account}` };
  }
  return {
    ok: false,
    text:
      typeof record.error === "string"
        ? record.error
        : "The connection test did not finish. Try again.",
  };
};

export const ConnectionTestButton = ({
  integrationId,
  label,
}: {
  integrationId: string;
  label: string;
}) => {
  const nameId = useId();
  const [pending, setPending] = useState(false);
  const [outcome, setOutcome] = useState<CheckOutcome | null>(null);

  const onTest = async () => {
    setPending(true);
    setOutcome(null);
    try {
      const response = await fetch(
        `/api/integrations/${encodeURIComponent(integrationId)}/check`,
        { method: "POST" },
      );
      const body: unknown = await response.json().catch(() => null);
      setOutcome(describeCheckResponse(response.ok, body));
    } catch {
      setOutcome({
        ok: false,
        text: "AgencyOS could not be reached. Check your network and try again.",
      });
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="flex flex-col items-start gap-2">
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="focus-visible:outline-3 focus-visible:outline-offset-3 focus-visible:outline-[#ff1493]"
        disabled={pending}
        focusableWhenDisabled
        aria-labelledby={nameId}
        onClick={onTest}
      >
        <span id={nameId}>
          {pending ? "Testing…" : "Test connection"}
          <span className="sr-only"> to {label}</span>
        </span>
      </Button>
      <p role="status" className="text-sm text-teal-800">
        {outcome?.ok ? outcome.text : null}
      </p>
      {outcome && !outcome.ok ? (
        <p role="alert" className="text-sm text-red-700">
          {outcome.text}
        </p>
      ) : null}
    </div>
  );
};
