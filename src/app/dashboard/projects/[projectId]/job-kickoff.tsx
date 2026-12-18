"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { fieldErrorsOf } from "@/lib/forms/field-errors";
import type { Job, JobState } from "@/lib/jobs/schemas";
import { describeJobState, isJobRunning } from "./job-state";

type JobKickoffProps = {
  projectId: string;
  initialJobs: Job[];
};

const POLL_MS = 3000;

const readError = async (response: Response): Promise<string> => {
  const body: unknown = await response.json().catch(() => ({}));
  const fields = fieldErrorsOf(body);
  if (fields) return Object.values(fields).join(" ");
  const message = (body as { error?: unknown }).error;
  return typeof message === "string" ? message : "Something went wrong. Try again.";
};

const newRequestKey = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

/** onFinished reloads the page: when the SOW is ready for a decision, and when the Job ends. */
const JobCard = ({ initial, onFinished }: { initial: Job; onFinished: () => void }) => {
  const [job, setJob] = useState(initial);
  const [deciding, setDeciding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const finishedRef = useRef(!isJobRunning(initial.state));

  useEffect(() => {
    if (!isJobRunning(job.state)) return;
    const timer = setTimeout(async () => {
      const response = await fetch(`/api/jobs/${job.id}`, { cache: "no-store" }).catch(() => null);
      if (response?.ok) {
        const next = (await response.json()) as Job;
        setJob(next);
        // The draft SOW is saved by the time the Job waits for a decision, so
        // reload the page's artifacts then, not only when the Job finishes.
        if (next.state === "awaiting_approval" && job.state !== "awaiting_approval") onFinished();
        if (!isJobRunning(next.state) && !finishedRef.current) {
          finishedRef.current = true;
          onFinished();
        }
      } else {
        // Keep polling; a missed poll is not a failed Job.
        setJob((current) => ({ ...current }));
      }
    }, POLL_MS);
    return () => clearTimeout(timer);
  }, [job, onFinished]);

  const decide = async (decision: "approve" | "deny") => {
    if (deciding) return;
    setDeciding(true);
    setError(null);
    const response = await fetch(`/api/jobs/${job.id}/decision`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ decision }),
    }).catch(() => null);
    if (response?.ok) {
      setJob((await response.json()) as Job);
    } else {
      setError(response ? await readError(response) : "The decision didn't reach the server. Try again.");
    }
    setDeciding(false);
  };

  const status = describeJobState(job.state as JobState);

  return (
    <li className="rounded-md border border-slate-200 px-4 py-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm text-slate-900 wrap-anywhere">{job.description}</p>
          <p className="mt-1 text-xs text-slate-500">
            Started {new Date(job.createdAt).toLocaleString()}
          </p>
        </div>
        <p
          role="status"
          aria-live="polite"
          className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${status.tone}`}
        >
          {status.label}
        </p>
      </div>
      {job.error ? <p className="mt-2 text-sm text-red-700">{job.error}</p> : null}
      {job.state === "awaiting_approval" ? (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <p className="text-sm text-slate-700">
            The draft SOW is under Delivery artifacts. Approving lets the Project Manager
            create the Tasks; it doesn&apos;t send anything to the Client.
          </p>
          <button
            type="button"
            aria-disabled={deciding}
            onClick={() => decide("approve")}
            className="rounded-md bg-teal-800 px-3 py-1.5 text-sm font-medium text-white hover:bg-teal-900 aria-disabled:opacity-60"
          >
            Approve SOW
          </button>
          <button
            type="button"
            aria-disabled={deciding}
            onClick={() => decide("deny")}
            className="rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50 aria-disabled:opacity-60"
          >
            Deny
          </button>
        </div>
      ) : null}
      {job.state === "completed" ? (
        <p className="mt-2 text-sm text-teal-800">
          {job.taskIds.length} Task{job.taskIds.length === 1 ? "" : "s"} added to the board below.
        </p>
      ) : null}
      {error ? <p className="mt-2 text-sm text-red-700">{error}</p> : null}
    </li>
  );
};

/** Start a job in one step, then watch it: brief, SOW, your approval, Tasks. */
export const JobKickoff = ({ projectId, initialJobs }: JobKickoffProps) => {
  const router = useRouter();
  const fieldId = useId();
  const [jobs, setJobs] = useState(initialJobs);
  const [description, setDescription] = useState("");
  const [requestKey, setRequestKey] = useState(newRequestKey);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const refresh = useCallback(() => router.refresh(), [router]);

  const start = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setError(null);
    const response = await fetch(`/api/projects/${projectId}/jobs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ description, requestKey }),
    }).catch(() => null);
    if (response?.ok) {
      const job = (await response.json()) as Job;
      setJobs((current) => [job, ...current.filter((candidate) => candidate.id !== job.id)]);
      setDescription("");
      setRequestKey(newRequestKey());
    } else {
      setError(response ? await readError(response) : "The job didn't reach the server. Try again.");
    }
    setPending(false);
  };

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
      <h2 className="text-lg font-medium text-slate-900">Start a job</h2>
      <p className="mt-2 text-sm text-slate-600">
        Describe the job. The Tech Lead drafts a brief, the Project Manager drafts a SOW for
        you to approve, then breaks it into Tasks.
      </p>
      <form onSubmit={start} className="mt-4 flex flex-col gap-2">
        <label htmlFor={fieldId} className="text-sm font-medium text-slate-700">
          What&apos;s the job?
        </label>
        <textarea
          id={fieldId}
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          rows={3}
          maxLength={4000}
          required
          className="rounded-md border border-slate-300 px-3 py-2 text-sm"
          placeholder="Five-page marketing site for a dental clinic, with online booking."
        />
        <div className="flex items-center gap-3">
          <button
            type="submit"
            aria-disabled={pending}
            className="rounded-md bg-teal-800 px-3 py-1.5 text-sm font-medium text-white hover:bg-teal-900 aria-disabled:opacity-60"
          >
            {pending ? "Starting…" : "Start job"}
          </button>
          <div role="status" aria-live="polite">
            {error ? <p className="text-sm text-red-700">{error}</p> : null}
          </div>
        </div>
      </form>
      {jobs.length > 0 ? (
        <ul className="mt-4 grid gap-3">
          {jobs.map((job) => (
            <JobCard key={job.id} initial={job} onFinished={refresh} />
          ))}
        </ul>
      ) : null}
    </section>
  );
};
