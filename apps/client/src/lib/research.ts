import type { ResearchRun, RunStatus } from "@/types";

export const RUN_STEPS = ["Enhance", "Brief", "Split", "Research", "Write", "Grade"];

export const runStatusLabel = (run: ResearchRun): string => {
  const labels: Record<RunStatus, string> = {
    waiting: "Waiting for answers",
    brief: "Editing brief",
    running: `Running: ${RUN_STEPS[run.step]}`,
    passed: "Passed",
    stopped: "Stopped after 4 attempts",
    failed: "Failed",
  };
  return labels[run.status];
};

export const runTone = (run: ResearchRun): "neutral" | "active" | "success" | "danger" => {
  if (run.status === "passed") return "success";
  if (run.status === "stopped" || run.status === "failed") return "danger";
  if (run.status === "running") return "active";
  return "neutral";
};

export type ResearchRunFilter = "All" | "Active" | "Passed" | "Stopped";

export const filterResearchRuns = (runs: ResearchRun[], filter: ResearchRunFilter): ResearchRun[] =>
  runs
    .filter((run) => {
      if (filter === "All") return true;
      if (filter === "Active") return ["waiting", "brief", "running"].includes(run.status);
      if (filter === "Passed") return run.status === "passed";
      return run.status === "stopped";
    })
    .sort((left, right) => Number(right.status === "waiting") - Number(left.status === "waiting"));

export const bestAttempt = (run: ResearchRun) =>
  run.attempts.reduce((best, attempt) => (attempt.score > best.score ? attempt : best), run.attempts[0]);

/** Section Researchers run in parallel, so several sections can be active at once. */
export const advanceRun = (run: ResearchRun): ResearchRun => {
  if (run.status !== "running") return run;
  const sections = run.sections.map((section) => ({ ...section }));
  const active = sections.find((s) => s.status === "Researching");
  if (active) {
    active.status = "Done";
    active.findings = active.findings || `${active.goal}: findings gathered from the library and web search.`;
    active.sources = active.sources.length ? active.sources : ["Client onboarding runbook"];
  }
  const next = sections.find((s) => s.status === "Queued" || s.status === "Redo");
  if (next) next.status = "Researching";
  const finished = sections.every((s) => s.status === "Done");
  return { ...run, sections, step: finished ? 4 : 3 };
};
