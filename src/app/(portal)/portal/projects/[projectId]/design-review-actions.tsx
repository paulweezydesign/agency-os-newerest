"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";

export const DesignReviewActions = ({
  projectId,
  reviewId,
  reviewTitle,
  afterDecisionFocusId,
}: {
  projectId: string;
  reviewId: string;
  reviewTitle: string;
  afterDecisionFocusId: string;
}) => {
  const router = useRouter();
  const [annotation, setAnnotation] = useState("");
  const [error, setError] = useState<string | null>(null);
  const annotationId = useId();

  const decide = async (decision: "approve" | "reject") => {
    setError(null);
    const response = await fetch(
      `/api/projects/${projectId}/design-reviews/${reviewId}/decision`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision, annotation: annotation || undefined }),
      },
    );
    const body = (await response.json()) as { error?: string };
    if (!response.ok) {
      setError(body.error ?? "Decision failed");
      return;
    }
    // These controls leave the page once the review is decided; keep focus on its title.
    document.getElementById(afterDecisionFocusId)?.focus();
    router.refresh();
  };

  return (
    <fieldset className="mt-3 flex min-w-0 flex-col gap-2">
      <legend className="sr-only">Decision: {reviewTitle}</legend>
      <label htmlFor={annotationId} className="text-sm text-slate-700">
        Annotation (optional)
      </label>
      <textarea
        id={annotationId}
        className="rounded-md border border-slate-300 px-3 py-2 text-sm"
        placeholder="Annotation (optional)"
        value={annotation}
        onChange={(e) => setAnnotation(e.target.value)}
      />
      {error ? <p role="alert" className="text-sm text-red-700">{error}</p> : null}
      <div className="flex gap-2">
        <button
          type="button"
          className="rounded-md bg-teal-800 px-3 py-1.5 text-sm text-white"
          onClick={() => decide("approve")}
        >
          Approve<span className="sr-only">: {reviewTitle}</span>
        </button>
        <button
          type="button"
          className="rounded-md border border-slate-300 px-3 py-1.5 text-sm"
          onClick={() => decide("reject")}
        >
          Reject<span className="sr-only">: {reviewTitle}</span>
        </button>
      </div>
    </fieldset>
  );
};
