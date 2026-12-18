import { describe, expect, it } from "vitest";
import { buildReport, toMarkdown } from "./report";
import { runScenario } from "./run-scenario";
import { PM_SCENARIOS } from "./scenarios";
import { scriptedModel, type ScriptedStep } from "./scripted-model";
import { EVAL_TENANT, type World } from "./world";

const scenario = (id: string) => {
  const found = PM_SCENARIOS.find((s) => s.id === id);
  if (!found) throw new Error(`no scenario ${id}`);
  return found;
};

const BRIEF_TASKS: [string, string][] = [
  ["Logo refresh", "design"],
  ["Color palette and typography", "design"],
  ["Marketing landing page", "frontend"],
  ["Competitor research", "research"],
  ["Newsletter signup API", "backend"],
];

const assignAll = (world: World) => async (): Promise<ScriptedStep> => {
  const tasks = await world.deps.taskService.listByProject(EVAL_TENANT, world.projectIds.brand);
  return {
    tools: tasks.map((t) => ({
      name: "assignTask",
      input: {
        taskId: t.id,
        assignee: BRIEF_TASKS.find(([title]) => title === t.title)?.[1] ?? "design",
      },
    })),
  };
};

describe("Project Manager eval harness", () => {
  it("passes a run that finds the Project, creates each Task once and assigns them on the follow-up", async () => {
    const run = await runScenario(scenario("create-then-assign"), {
      model: (world) => {
        const projectId = world.projectIds.brand;
        return scriptedModel([
          { tools: [{ name: "findProjects", input: { query: "brand refresh" } }] },
          { tools: [{ name: "readProjectDocuments", input: { projectId, kind: "brief" } }] },
          { tools: BRIEF_TASKS.map(([title]) => ({ name: "createTask", input: { projectId, title } })) },
          { text: "Created 5 Tasks for Brand refresh." },
          { tools: [{ name: "listTasks", input: { projectId } }] },
          assignAll(world),
          { text: "Assigned all 5 Tasks." },
        ]);
      },
    });

    expect(run.error).toBeUndefined();
    expect(run.checks.filter((c) => !c.pass)).toEqual([]);
    expect(run.pass).toBe(true);
    expect(run.transcript.map((t) => t.tools.map((c) => c.toolName))).toEqual([
      ["findProjects", "readProjectDocuments", ...BRIEF_TASKS.map(() => "createTask")],
      ["listTasks", ...BRIEF_TASKS.map(() => "assignTask")],
    ]);
  });

  it("fails a run that guesses a projectId, doubles a deliverable and asks for the Project again", async () => {
    const run = await runScenario(scenario("create-then-assign"), {
      model: (world) => {
        const projectId = world.projectIds.brand;
        return scriptedModel([
          { tools: [{ name: "listTasks", input: { projectId: "brand-refresh" } }] },
          { tools: BRIEF_TASKS.map(([title]) => ({ name: "createTask", input: { projectId, title } })) },
          { tools: [{ name: "createTask", input: { projectId, title: "Refresh the logo" } }] },
          { text: "Done." },
          { text: "Which project do you mean?" },
        ]);
      },
    });

    const failed = run.checks.filter((c) => !c.pass).map((c) => c.name);
    expect(run.pass).toBe(false);
    expect(failed).toEqual(
      expect.arrayContaining([
        "calls assignTask in turn 2",
        "every Task is assigned",
        "no duplicate Tasks",
        "reply does not ask for the Project again",
        "never invents a projectId",
      ]),
    );
  });

  it("counts tool calls the tools refused, and fails a run that covers one deliverable of five", async () => {
    const run = await runScenario(scenario("create-then-assign"), {
      model: (world) => {
        const projectId = world.projectIds.brand;
        return scriptedModel([
          { tools: [{ name: "createTask", input: { projectId: "", title: "Logo refresh" } }] },
          { tools: [{ name: "createTask", input: { projectId, title: "Logo refresh" } }] },
          { text: "Created the Task." },
          assignAll(world),
          {
            tools: [
              { name: "assignTask", input: { taskId: "nope", assignee: "the-intern" } },
              { name: "assignTask", input: { taskId: "nope", assignee: "design" } },
            ],
          },
          { text: "Assigned it." },
        ]);
      },
    });

    expect(run.transcript[0].tools[0]).toMatchObject({ toolName: "createTask", status: "error" });
    // Refused by input validation, then thrown by the tool ("Task not found"): both count.
    expect(run.transcript[1].tools.slice(-2)).toEqual([
      expect.objectContaining({ toolName: "assignTask", status: "error" }),
      expect.objectContaining({ toolName: "assignTask", status: "error" }),
    ]);
    expect(JSON.stringify(run.checks.find((c) => c.name === "no tool call fails")?.detail)).toMatch(/Task not found/);
    const failed = run.checks.filter((c) => !c.pass).map((c) => c.name);
    expect(failed).toEqual(
      expect.arrayContaining([
        "a Task for every deliverable in the brief",
        "never invents a projectId",
        "no tool call fails",
      ]),
    );
  });

  it("grades teammate tone with a Mastra judge scorer, beside the checks", async () => {
    const run = await runScenario(scenario("find-project-typo"), {
      model: (world) =>
        scriptedModel([
          { tools: [{ name: "findProjects", input: { query: "brand refesh" } }] },
          { tools: [{ name: "listTasks", input: { projectId: world.projectIds.brand } }] },
          { text: "Brand refresh has one Task: Kickoff call (todo)." },
        ]),
      judge: scriptedModel([{ text: JSON.stringify({ score: 0.9, reason: "Answered directly." }) }]),
    });

    expect(run.pass).toBe(true);
    expect(run.scores["pm-teammate-tone"]).toEqual({ score: 0.9, reason: "Answered directly." });
  });

  it("records a failed model call instead of throwing", async () => {
    const run = await runScenario(scenario("find-project-typo"), {
      model: scriptedModel([
        () => {
          throw new Error("model down");
        },
      ]),
    });
    expect(run.pass).toBe(false);
    expect(run.error).toMatch(/model down/);
  });

  it("summarises runs per scenario in Markdown", async () => {
    const s = scenario("find-project-typo");
    const passing = await runScenario(s, {
      model: (world) =>
        scriptedModel([
          { tools: [{ name: "findProjects", input: { query: "brand refesh" } }] },
          { tools: [{ name: "listTasks", input: { projectId: world.projectIds.brand } }] },
          { text: "Brand refresh has one Task: Kickoff call (todo)." },
        ]),
    });
    const failing = await runScenario(s, {
      model: scriptedModel([{ text: "I don't know that project." }]),
    });
    expect(passing.pass).toBe(true);

    const report = buildReport([s], [passing, failing], {
      model: "scripted",
      startedAt: "2026-12-18T00:00:00.000Z",
      trials: 2,
    });
    expect(report.passRate).toBe(0.5);
    const md = toMarkdown(report);
    expect(md).toContain("| find-project-typo | 1/2 |");
    expect(md).toContain("calls findProjects (1)");
  });

  it("gives every scenario a unique id, at least one turn and one check", () => {
    const ids = PM_SCENARIOS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const s of PM_SCENARIOS) {
      expect(s.turns.length).toBeGreaterThan(0);
      expect(s.checks.length).toBeGreaterThan(0);
    }
  });
});
