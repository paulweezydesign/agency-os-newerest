import type { ResearchRun } from "./types.js";

/** Section Researchers run in parallel, so several sections can be active at once. */
export const advanceRun = (run: ResearchRun): ResearchRun => {
  if (run.status !== "running") return run;
  const sections = run.sections.map((section) => ({ ...section }));
  const active = sections.find((s) => s.status === "Researching");
  if (active) {
    active.status = "Done";
    active.findings = active.findings || active.goal + ": findings gathered from the library and web search.";
    active.sources = active.sources.length ? active.sources : ["Client onboarding runbook"];
  }
  const next = sections.find((s) => s.status === "Queued" || s.status === "Redo");
  if (next) next.status = "Researching";
  const finished = sections.every((s) => s.status === "Done");
  return { ...run, sections, step: finished ? 4 : 3 };
};
