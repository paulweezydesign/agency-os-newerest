"use client";

import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent } from "react";

export type DesignReviewFields = {
  title: string;
  assetUrl: string;
  figmaUrl: string;
};

export const DESIGN_REVIEW_UNREACHABLE =
  "The design review was not created: AgencyOS could not be reached. Check your connection and try again. What you typed is still here.";

export const designReviewServerError = (status: number) =>
  `The design review was not created: the server answered with an error (HTTP ${status}). Try again. What you typed is still here.`;

/** Sends the form. Resolves with the message to show, or null once the review is created; it never throws. */
export const createDesignReview = async (
  projectId: string,
  { title, assetUrl, figmaUrl }: DesignReviewFields,
): Promise<string | null> => {
  let response: Response;
  try {
    response = await fetch(`/api/projects/${projectId}/design-reviews`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title,
        ...(assetUrl ? { assetUrl } : {}),
        ...(figmaUrl ? { figmaUrl } : {}),
      }),
    });
  } catch {
    return DESIGN_REVIEW_UNREACHABLE;
  }
  if (response.ok) {
    return null;
  }
  // A proxy in front of the app can answer with an HTML page instead of the app's JSON.
  const body = (await response.json().catch(() => null)) as {
    error?: unknown;
  } | null;
  if (body === null) {
    return designReviewServerError(response.status);
  }
  return typeof body.error === "string" && body.error
    ? body.error
    : "Failed to create design review";
};

export const CreateDesignReviewForm = ({
  projectId,
}: {
  projectId: string;
}) => {
  const router = useRouter();
  const [title, setTitle] = useState("");
  const [assetUrl, setAssetUrl] = useState("");
  const [figmaUrl, setFigmaUrl] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const errorId = useId();

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (pending) {
      return;
    }
    setError(null);
    setPending(true);
    const failure = await createDesignReview(projectId, {
      title,
      assetUrl,
      figmaUrl,
    });
    setPending(false);
    if (failure) {
      setError(failure);
      return;
    }
    router.refresh();
  };

  return (
    <form className="flex flex-col gap-3" onSubmit={onSubmit}>
      <label className="text-sm text-slate-700">
        Title<span aria-hidden="true"> (required)</span>
        <input
          className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          required
        />
      </label>
      <label className="text-sm text-slate-700">
        Asset URL (optional if Figma link is set)
        <input
          className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2"
          value={assetUrl}
          onChange={(e) => setAssetUrl(e.target.value)}
          placeholder="https://cdn.example.com/design.png"
        />
      </label>
      <label className="text-sm text-slate-700">
        Figma URL (optional deep-link)
        <input
          className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2"
          value={figmaUrl}
          onChange={(e) => setFigmaUrl(e.target.value)}
          placeholder="https://www.figma.com/file/... or /design/..."
        />
      </label>
      {error ? (
        <p id={errorId} role="alert" className="text-sm text-red-700">
          {error}
        </p>
      ) : null}
      {/* aria-disabled, not disabled: the button keeps focus while the form is sent. */}
      <button
        type="submit"
        aria-disabled={pending || undefined}
        aria-describedby={error ? errorId : undefined}
        className="rounded-md bg-teal-800 px-4 py-2 text-sm text-white hover:bg-teal-700 aria-disabled:opacity-60"
      >
        {pending ? "Creating…" : "Create design review"}
      </button>
    </form>
  );
};
