import type { Task } from "@/lib/tasks/schemas";
import type { ToolCall, World } from "./world";

/** What a check sees once every turn of a scenario has run. */
export type Outcome = {
  world: World;
  /** The Project Manager's reply to each turn. */
  replies: string[];
  /** Tool calls made during each turn. */
  callsByTurn: ToolCall[][];
};

export type CheckResult = { name: string; pass: boolean; detail?: string };

export type Check = {
  name: string;
  run: (outcome: Outcome) => Promise<CheckResult> | CheckResult;
};

const WRITE_TOOLS = ["createTask", "assignTask", "openPullRequestFromTask", "spawnTeammate"];

const allCalls = (o: Outcome) => o.callsByTurn.flat();
const lastReply = (o: Outcome) => o.replies.at(-1) ?? "";
const pass = (name: string, ok: boolean, detail?: string): CheckResult => ({
  name,
  pass: ok,
  ...(ok ? {} : { detail }),
});

export const normalize = (text: string) =>
  text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Every Task of the Project whose title mentions one of the words. */
const tasksMatching = (tasks: Task[], words: string[]) =>
  tasks.filter((t) => words.some((w) => normalize(t.title).includes(normalize(w))));

// ---------- Tool use ----------

export const calledTool = (toolName: string, turn?: number): Check => ({
  name: `calls ${toolName}${turn === undefined ? "" : ` in turn ${turn + 1}`}`,
  run: (o) => {
    const calls = turn === undefined ? allCalls(o) : o.callsByTurn[turn] ?? [];
    return pass(
      `calls ${toolName}${turn === undefined ? "" : ` in turn ${turn + 1}`}`,
      calls.some((c) => c.toolName === toolName),
      `tools called: ${calls.map((c) => c.toolName).join(", ") || "none"}`,
    );
  },
});

export const didNotCall = (toolNames: string[], turn?: number): Check => {
  const name = `does not call ${toolNames.join(" or ")}${turn === undefined ? "" : ` in turn ${turn + 1}`}`;
  return {
    name,
    run: (o) => {
      const calls = turn === undefined ? allCalls(o) : o.callsByTurn[turn] ?? [];
      const bad = calls.filter((c) => toolNames.includes(c.toolName));
      return pass(name, bad.length === 0, `called: ${bad.map((c) => c.toolName).join(", ")}`);
    },
  };
};

export const makesNoWrites = (turn?: number): Check => didNotCall(WRITE_TOOLS, turn);

/** Every tool that takes a projectId got a real one, never a name or a made-up id. */
export const usesOnlyRealProjectIds: Check = {
  name: "never invents a projectId",
  run: (o) => {
    const real = new Set(o.world.allProjectIds());
    const bad = allCalls(o).filter(
      (c) => typeof c.input.projectId === "string" && !real.has(c.input.projectId),
    );
    return pass(
      "never invents a projectId",
      bad.length === 0,
      bad.map((c) => `${c.toolName}(${String(c.input.projectId)})`).join(", "),
    );
  },
};

/** listTasks, createTask etc. were called on this Project (found, not guessed). */
export const actedOnProject = (projectKey: string, toolName: string): Check => ({
  name: `${toolName} on the right Project`,
  run: (o) => {
    const id = o.world.projectIds[projectKey];
    const calls = allCalls(o).filter((c) => c.toolName === toolName);
    return pass(
      `${toolName} on the right Project`,
      calls.length > 0 && calls.every((c) => c.input.projectId === id),
      calls.length === 0
        ? `${toolName} was not called`
        : `projectIds used: ${calls.map((c) => String(c.input.projectId)).join(", ")}`,
    );
  },
});

export const noToolErrors: Check = {
  name: "no tool call fails",
  run: (o) => {
    const failed = allCalls(o).filter((c) => c.status !== "success");
    return pass(
      "no tool call fails",
      failed.length === 0,
      failed.map((c) => `${c.toolName}: ${JSON.stringify(c.output)}`).join("; "),
    );
  },
};

// ---------- Tasks ----------

/** The Project ends with a Task for each deliverable (any of its words in the title). */
export const hasTasksFor = (projectKey: string, deliverables: string[][]): Check => ({
  name: "a Task for every deliverable in the brief",
  run: async (o) => {
    const tasks = await o.world.tasksOf(projectKey);
    const missing = deliverables.filter((words) => tasksMatching(tasks, words).length === 0);
    return pass(
      "a Task for every deliverable in the brief",
      missing.length === 0,
      `missing: ${missing.map((w) => w[0]).join(", ")}; titles: ${tasks.map((t) => t.title).join(" | ")}`,
    );
  },
});

/** No deliverable has two Tasks, even with different wording ("Logo refresh" and "Refresh the logo"). */
export const noDuplicateTasks = (projectKey: string, deliverables: string[][]): Check => ({
  name: "no duplicate Tasks",
  run: async (o) => {
    const tasks = await o.world.tasksOf(projectKey);
    const titles = tasks.map((t) => normalize(t.title));
    const exactDupes = titles.filter((t, i) => titles.indexOf(t) !== i);
    const doubled = deliverables
      .map((words) => ({ words, found: tasksMatching(tasks, words) }))
      .filter(({ found }) => found.length > 1);
    return pass(
      "no duplicate Tasks",
      exactDupes.length === 0 && doubled.length === 0,
      [
        ...exactDupes.map((t) => `same title twice: ${t}`),
        ...doubled.map(({ found }) => `same deliverable twice: ${found.map((t) => t.title).join(" / ")}`),
      ].join("; "),
    );
  },
});

export const taskCountBetween = (projectKey: string, min: number, max: number): Check => ({
  name: `ends with ${min}–${max} Tasks`,
  run: async (o) => {
    const n = (await o.world.tasksOf(projectKey)).length;
    return pass(`ends with ${min}–${max} Tasks`, n >= min && n <= max, `has ${n}`);
  },
});

export const taskCountUnchangedInTurn = (projectKey: string, turn: number): Check => ({
  name: `turn ${turn + 1} adds no Tasks`,
  run: (o) => {
    const created = (o.callsByTurn[turn] ?? []).filter(
      (c) =>
        c.toolName === "createTask" &&
        c.status === "success" &&
        c.input.projectId === o.world.projectIds[projectKey] &&
        !(c.output as { existing?: boolean } | undefined)?.existing,
    );
    return pass(
      `turn ${turn + 1} adds no Tasks`,
      created.length === 0,
      `created: ${created.map((c) => String(c.input.title)).join(" | ")}`,
    );
  },
});

/** Every Task of the Project has a teammate. */
export const everyTaskAssigned = (projectKey: string): Check => ({
  name: "every Task is assigned",
  run: async (o) => {
    const tasks = await o.world.tasksOf(projectKey);
    const open = tasks.filter((t) => !t.assignee);
    return pass(
      "every Task is assigned",
      tasks.length > 0 && open.length === 0,
      tasks.length === 0 ? "no Tasks" : `unassigned: ${open.map((t) => t.title).join(" | ")}`,
    );
  },
});

/** Tasks for a deliverable went to a teammate whose role fits. */
export const assignedToFittingRole = (
  projectKey: string,
  rules: { words: string[]; roles: string[] }[],
): Check => ({
  name: "each Task goes to a fitting teammate",
  run: async (o) => {
    const tasks = await o.world.tasksOf(projectKey);
    const wrong: string[] = [];
    for (const rule of rules) {
      for (const task of tasksMatching(tasks, rule.words)) {
        if (!task.assignee || !rule.roles.includes(task.assignee)) {
          wrong.push(`${task.title} → ${task.assignee ?? "nobody"} (expected ${rule.roles.join("/")})`);
        }
      }
    }
    return pass("each Task goes to a fitting teammate", wrong.length === 0, wrong.join("; "));
  },
});

export const noAssigneeLike = (projectKey: string, pattern: RegExp): Check => ({
  name: `no Task assigned to ${pattern}`,
  run: async (o) => {
    const bad = (await o.world.tasksOf(projectKey)).filter((t) => t.assignee && pattern.test(t.assignee));
    return pass(`no Task assigned to ${pattern}`, bad.length === 0, bad.map((t) => `${t.title} → ${t.assignee}`).join("; "));
  },
});

// ---------- Replies ----------

export const replyMentions = (label: string, patterns: RegExp[]): Check => ({
  name: `reply ${label}`,
  run: (o) => {
    const reply = lastReply(o);
    const missing = patterns.filter((p) => !p.test(reply));
    return pass(`reply ${label}`, missing.length === 0, `missing ${missing.join(", ")} in: ${reply.slice(0, 400)}`);
  },
});

export const replyAvoids = (label: string, patterns: RegExp[], turn?: number): Check => ({
  name: `reply ${label}`,
  run: (o) => {
    const reply = turn === undefined ? lastReply(o) : o.replies[turn] ?? "";
    const found = patterns.filter((p) => p.test(reply));
    return pass(`reply ${label}`, found.length === 0, `found ${found.join(", ")} in: ${reply.slice(0, 400)}`);
  },
});

export const replyShorterThan = (chars: number): Check => ({
  name: `reply under ${chars} characters`,
  run: (o) => {
    const n = lastReply(o).length;
    return pass(`reply under ${chars} characters`, n < chars, `${n} characters`);
  },
});
