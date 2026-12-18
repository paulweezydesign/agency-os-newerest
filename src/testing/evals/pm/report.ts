import type { Scenario } from "./scenarios";
import type { ScenarioRun } from "./run-scenario";

export type EvalReport = {
  agent: "project-manager";
  model: string;
  startedAt: string;
  trials: number;
  /** Share of scenario runs where every check passed, 0 to 1. */
  passRate: number;
  scenarios: {
    id: string;
    why: string;
    passed: number;
    trials: number;
    /** Check name → how many trials it failed in. */
    failedChecks: Record<string, number>;
    runs: ScenarioRun[];
  }[];
};

export const buildReport = (
  scenarios: Scenario[],
  runs: ScenarioRun[],
  meta: { model: string; startedAt: string; trials: number },
): EvalReport => {
  const perScenario = scenarios.map((s) => {
    const mine = runs.filter((r) => r.scenarioId === s.id);
    const failedChecks: Record<string, number> = {};
    for (const run of mine) {
      if (run.error) failedChecks["model call failed"] = (failedChecks["model call failed"] ?? 0) + 1;
      for (const c of run.checks) {
        if (!c.pass) failedChecks[c.name] = (failedChecks[c.name] ?? 0) + 1;
      }
    }
    return {
      id: s.id,
      why: s.why,
      passed: mine.filter((r) => r.pass).length,
      trials: mine.length,
      failedChecks,
      runs: mine,
    };
  });
  return {
    agent: "project-manager",
    ...meta,
    passRate: runs.length === 0 ? 0 : runs.filter((r) => r.pass).length / runs.length,
    scenarios: perScenario,
  };
};

const firstFailure = (runs: ScenarioRun[]) => {
  for (const run of runs) {
    if (run.error) return run.error;
    const failed = run.checks.find((c) => !c.pass);
    if (failed) return `${failed.name}: ${failed.detail ?? ""}`;
  }
  return "";
};

/** A short Markdown summary: one row per scenario, then what failed. */
export const toMarkdown = (report: EvalReport): string => {
  const pct = (n: number) => `${Math.round(n * 100)}%`;
  const lines = [
    `# Project Manager evals`,
    ``,
    `Model **${report.model}**, ${report.trials} trial(s) per scenario, run ${report.startedAt}.`,
    ``,
    `**Overall: ${pct(report.passRate)} of runs passed every check.**`,
    ``,
    `| Scenario | Passed | Failing checks |`,
    `| --- | --- | --- |`,
    ...report.scenarios.map(
      (s) =>
        `| ${s.id} | ${s.passed}/${s.trials} | ${
          Object.entries(s.failedChecks)
            .map(([name, n]) => `${name} (${n})`)
            .join("; ") || "—"
        } |`,
    ),
  ];
  const failing = report.scenarios.filter((s) => s.passed < s.trials);
  if (failing.length > 0) {
    lines.push(``, `## What went wrong`, ``);
    for (const s of failing) {
      lines.push(`- **${s.id}**: ${s.why}`, `  - ${firstFailure(s.runs).replace(/\n/g, " ").slice(0, 500)}`);
    }
  }
  return `${lines.join("\n")}\n`;
};
