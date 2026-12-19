import type { JobState } from "@/lib/jobs/schemas";

const LABELS: Record<JobState, { label: string; tone: string }> = {
  queued: { label: "Starting", tone: "bg-slate-100 text-slate-700" },
  drafting_brief: { label: "Drafting the brief", tone: "bg-sky-50 text-sky-900" },
  drafting_sow: { label: "Drafting the SOW", tone: "bg-sky-50 text-sky-900" },
  awaiting_approval: { label: "Waiting for your approval", tone: "bg-amber-50 text-amber-900" },
  creating_tasks: { label: "Creating Tasks", tone: "bg-sky-50 text-sky-900" },
  completed: { label: "Done", tone: "bg-teal-50 text-teal-900" },
  denied: { label: "SOW denied", tone: "bg-slate-100 text-slate-700" },
  failed: { label: "Stopped", tone: "bg-red-50 text-red-800" },
};

export const describeJobState = (state: JobState) => LABELS[state];

/** Still moving, so the card keeps checking. A Job waiting for approval is polled too, for a decision made elsewhere. */
export const isJobRunning = (state: JobState): boolean =>
  !["completed", "denied", "failed"].includes(state);
