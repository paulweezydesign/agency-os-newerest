import { AsyncLocalStorage } from "node:async_hooks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LinearClientError,
  LinearIssueNotFoundError,
  type LinearClient,
  type LinearIssue,
} from "@/lib/linear/linear-client";
import { mapAgencyTaskToLinear } from "@/lib/linear/map-task";
import { syncTaskToLinear } from "@/lib/linear/push-task-to-linear";
import { createInMemorySyncLogRepository as createLinearLogs } from "@/lib/linear/sync-log-repository";
import { mapAgencyTaskToMonday } from "@/lib/monday-sync/map-task";
import {
  MondayClientError,
  type MondayClient,
  type MondayItem,
} from "@/lib/monday-sync/monday-client";
import { syncTaskToMonday } from "@/lib/monday-sync/push-task-to-monday";
import { createInMemorySyncLogRepository as createMondayLogs } from "@/lib/monday-sync/sync-log-repository";
import type { Task, TaskStatus } from "./schemas";
import {
  createInMemoryTaskRepository,
  TRACKER_LINK_CLAIM_TTL_MS,
  type TaskRepository,
  type TrackerLinkField,
} from "./task-repository";

// Pushes of one Task to both trackers through seeded interleavings. Every
// claim, mark, finish and link, every tracker call and every tracker answer
// waits until the seed's schedule releases it, among saves, tracker failures,
// records deleted in a tracker, changes made in a tracker and the tracker's
// reports of every change. Once everything has settled, each run checks what
// the pushes promise. A failure names its seed and lists its steps; set
// TRACKER_PUSH_SEED to run that seed alone.

type Fields = { title: string; description: string; status: string; assignee: string | null };

type Scenario = {
  linked: boolean;
  trackerFailures: boolean;
  deletions: boolean;
  /** Changes made in the trackers, and each tracker's report of every change to it. */
  reports: boolean;
  /** Pushes stopped mid-flight, claims outliving their lifetime, failed storage calls. */
  outages: boolean;
};

type Step = { push: number; label: string; outcomes: readonly string[]; run: (outcome: string) => void };

type Report = { id: string; fields: Array<"status" | "assignee">; values: Fields };

type Tracker = {
  field: TrackerLinkField;
  records: Map<string, Fields>;
  ids: number;
  inFlight: number;
  creates: number;
  deletions: number;
  attempts: Array<{ revision: number; sent: Partial<Fields>; ok?: boolean }>;
  /** The revision of the Task each applied push was claimed at, in the order the tracker applied them. */
  applied: number[];
  lastWrite: number;
  lastDeletion: number;
  reports: Report[];
};

const TENANT = "tenant-a";
const NO_FIELDS: Fields = { title: "", description: "", status: "", assignee: null };
const SEEDS = 200;
const STATUSES: readonly TaskStatus[] = ["todo", "in_progress", "done"];
const ASSIGNEES = [null, "alice@agency.test", "bob@agency.test"];
const TRACKER_STATUS: Record<TrackerLinkField, Record<TaskStatus, string>> = {
  linearIssueId: { todo: "unstarted", in_progress: "started", done: "completed" },
  mondayItemId: { todo: "not_started", in_progress: "working_on_it", done: "done" },
};

const seeded = (seed: number) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const sameFields = (left: Partial<Fields> | undefined, right: Fields): boolean =>
  left !== undefined &&
  left.title === right.title &&
  left.description === right.description &&
  left.status === right.status &&
  left.assignee === right.assignee;

/** The push a call belongs to, and the revision of the Task its last claim answered. */
const pushContext = new AsyncLocalStorage<{ push: number; revision: number }>();

const settle = async () => {
  for (let turn = 0; turn < 8; turn += 1) await new Promise((resolve) => setImmediate(resolve));
};

const runSchedule = async (seed: number, scenario: Scenario) => {
  const random = seeded(seed);
  const pick = <T,>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
  const steps: string[] = [];
  const problems: string[] = [];
  const waiting: Step[] = [];
  const stopped = new Set<number>();
  const exempt = { stopped: false, expired: false, unknownCreate: false, storage: false };

  // Every stored version of the Task gets the next revision.
  const revisions = new WeakMap<Task, number>();
  let revision = 0;
  const numbered = <T extends Task | null>(task: T): T => {
    if (task !== null) revisions.set(task, (revision += 1));
    return task;
  };
  const stored = createInMemoryTaskRepository();
  const holders = new Map<TrackerLinkField, string>();

  const gated = <T,>(
    label: string,
    call: () => Promise<T>,
    done: (result: T, push: { push: number; revision: number } | undefined) => void,
  ) =>
    new Promise<T>((resolve, reject) => {
      const push = pushContext.getStore();
      waiting.push({
        push: push?.push ?? 0,
        label,
        outcomes: scenario.outages ? ["done", "done", "done", "done", "done", "refused", "reply lost"] : ["done"],
        run: (outcome) => {
          if (outcome === "refused") {
            exempt.storage = true;
            reject(new Error("storage unavailable"));
            return;
          }
          void call().then((result) => {
            done(result, push);
            if (outcome === "reply lost") {
              exempt.storage = true;
              reject(new Error("storage reply lost"));
            } else resolve(result);
          });
        },
      });
    });

  const tasks: TaskRepository = {
    ...stored,
    create: async (input) => numbered(await stored.create(input)),
    updateByTenantAndId: async (tenantId, id, patch) =>
      numbered(await stored.updateByTenantAndId(tenantId, id, patch)),
    claimTrackerPush: (tenantId, id, field, claim) =>
      gated(`claim ${field}`, () => stored.claimTrackerPush(tenantId, id, field, claim), (task, push) => {
        if (task === null) return;
        if (holders.has(field)) exempt.expired = true;
        holders.set(field, claim.token);
        if (push) push.revision = revisions.get(task)!;
      }),
    markTrackerPushPending: (tenantId, id, field, now) =>
      gated(`mark ${field}`, () => stored.markTrackerPushPending(tenantId, id, field, now), () => undefined),
    finishTrackerPush: (tenantId, id, field, token) =>
      gated(`finish ${field}`, () => stored.finishTrackerPush(tenantId, id, field, token), (finished) => {
        if (finished !== null) holders.delete(field);
      }),
    completeTrackerLink: (tenantId, id, field, token, link) =>
      gated(`link ${field}`, () => stored.completeTrackerLink(tenantId, id, field, token, link), (task) => {
        if (task === null) return;
        numbered(task);
        holders.delete(field);
      }),
  };

  const tracker = (field: TrackerLinkField): Tracker => ({
    field,
    records: new Map(),
    ids: 0,
    inFlight: 0,
    creates: 0,
    deletions: 0,
    attempts: [],
    applied: [],
    lastWrite: 0,
    lastDeletion: -1,
    reports: [],
  });
  const trackers = [tracker("linearIssueId"), tracker("mondayItemId")] as const;
  const [linearTracker, mondayTracker] = trackers;
  let clock = 0;
  const newId = (target: Tracker) => {
    target.ids += 1;
    return target.field === "linearIssueId"
      ? `00000000-0000-4000-8000-${String(target.ids).padStart(12, "0")}`
      : String(2_000_000_000 + target.ids);
  };
  const failure = (target: Tracker, outcome: "not_performed" | "unknown") =>
    target.field === "linearIssueId"
      ? new LinearClientError(`Linear ${outcome}`, { status: 503, outcome })
      : new MondayClientError(`Monday.com ${outcome}`, { status: 503, outcome });
  const gone = (target: Tracker) =>
    target.field === "linearIssueId"
      ? new LinearIssueNotFoundError("Linear issue is in the trash.")
      : new MondayClientError("Item not found.", {
          status: 200,
          code: "ResourceNotFoundException",
          outcome: "not_performed",
        });
  const report = (target: Tracker, id: string, before: Fields, after: Fields) => {
    if (!scenario.reports) return;
    const fields = (["status", "assignee"] as const).filter((name) => before[name] !== after[name]);
    if (fields.length > 0) target.reports.push({ id, fields: [...fields], values: after });
  };

  const send = (target: Tracker, kind: "create" | "update", id: string | null, sent: Partial<Fields>) =>
    new Promise<Fields & { id: string }>((resolve, reject) => {
      const push = pushContext.getStore()!;
      if (target.inFlight > 0 && !exempt.expired) {
        problems.push(`G1: two pushes in flight to ${target.field}`);
      }
      target.inFlight += 1;
      const attempt: Tracker["attempts"][number] = { revision: push.revision, sent };
      target.attempts.push(attempt);
      waiting.push({
        push: push.push,
        label: `${kind} reaches ${target.field}`,
        outcomes: scenario.trackerFailures
          ? ["ok", "ok", "ok", "refused", "unknown, applied", "unknown, not applied"]
          : ["ok"],
        run: (outcome) => {
          target.lastWrite = clock += 1;
          let error: Error | null = null;
          let answer: (Fields & { id: string }) | null = null;
          if (kind === "update" && !target.records.has(id!)) {
            error = gone(target);
          } else if (outcome === "ok" || outcome === "unknown, applied") {
            const recordId = id ?? newId(target);
            const before = target.records.get(recordId);
            // A push always sends every field, so a new record has them all.
            const after: Fields = { ...(before ?? NO_FIELDS), ...sent };
            target.records.set(recordId, after);
            target.applied.push(push.revision);
            if (before) report(target, recordId, before, after);
            else target.creates += 1;
            answer = { ...after, id: recordId };
          }
          if (error === null && outcome === "refused") error = failure(target, "not_performed");
          if (error === null && outcome.startsWith("unknown")) {
            error = failure(target, "unknown");
            if (kind === "create") exempt.unknownCreate = true;
          }
          waiting.push({
            push: push.push,
            label: `${target.field} answers the ${kind}`,
            outcomes: ["ok"],
            run: () => {
              target.inFlight -= 1;
              attempt.ok = error === null;
              if (error) reject(error);
              else resolve(answer!);
            },
          });
        },
      });
    });

  const linear: LinearClient = {
    findUserId: async () => null,
    createIssue: (input) => send(linearTracker, "create", null, input) as Promise<LinearIssue>,
    updateIssue: (id, input) => send(linearTracker, "update", id, input) as Promise<LinearIssue>,
  };
  const monday: MondayClient = {
    readItem: async () => {
      throw new Error("not read by a push");
    },
    createItem: (input) => send(mondayTracker, "create", null, input) as Promise<MondayItem>,
    updateItem: (id, input) => send(mondayTracker, "update", id, input) as Promise<MondayItem>,
  };
  const toLinear = syncTaskToLinear({ tasks, syncLogs: createLinearLogs(), getLinear: () => linear });
  const toMonday = syncTaskToMonday({ tasks, syncLogs: createMondayLogs(), getMonday: () => monday });

  vi.setSystemTime(new Date("2026-12-10T12:00:00.000Z"));
  const created = await tasks.create({
    tenantId: TENANT,
    projectId: "project-1",
    title: "T0",
    description: "",
    status: "todo",
    assignee: null,
  });
  if (scenario.linked) {
    const links: Partial<Record<TrackerLinkField, string>> = {};
    for (const target of trackers) {
      const id = newId(target);
      target.records.set(
        id,
        target.field === "linearIssueId" ? mapAgencyTaskToLinear(created) : mapAgencyTaskToMonday(created),
      );
      links[target.field] = id;
    }
    await tasks.updateByTenantAndId(TENANT, created.id, links);
  }
  const current = async () => (await stored.getByTenantAndId(TENANT, created.id))!;

  let pushes = 0;
  const results: Array<Promise<unknown>> = [];
  const start = (field: TrackerLinkField, copy: Task) => {
    pushes += 1;
    const sync = field === "linearIssueId" ? toLinear : toMonday;
    const result = pushContext.run({ push: pushes, revision: 0 }, () => sync(copy));
    results.push(result.catch((error: unknown) => problems.push(`G6: push ${pushes} threw ${String(error)}`)));
    steps.push(`push ${pushes} to ${field}`);
  };

  let saves = 0;
  const save = async () => {
    saves += 1;
    const patch =
      random() < 0.15
        ? {}
        : {
            status: pick(STATUSES),
            assignee: pick(ASSIGNEES),
            ...(random() < 0.6 ? { title: `T${saves}` } : {}),
          };
    const saved = (await tasks.updateByTenantAndId(TENANT, created.id, patch))!;
    steps.push(`save ${saves} ${JSON.stringify(patch)}`);
    // A push may be given a copy older than the Task its claim answers.
    const copy = random() < 0.2 ? created : saved;
    start("linearIssueId", copy);
    start("mondayItemId", copy);
  };

  const changeInTracker = async (target: Tracker) => {
    const link = (await current())[target.field];
    const before = link ? target.records.get(link) : undefined;
    if (!link || !before) return;
    const after = {
      ...before,
      status: TRACKER_STATUS[target.field][pick(STATUSES)],
      assignee: pick(ASSIGNEES),
    };
    target.records.set(link, after);
    target.lastWrite = clock += 1;
    report(target, link, before, after);
    steps.push(`changed in ${target.field}: ${JSON.stringify(after)}`);
  };

  // As the inbound handlers do: Linear's report carries the new values, the
  // Monday.com handler reads the item when the report arrives. Only changed
  // fields are written, through the repository, and the Task goes on to the
  // other tracker only.
  const deliver = async (target: Tracker) => {
    const { id, fields, values } = target.reports.shift()!;
    const task = await current();
    if (task[target.field] !== id) return;
    const record = target.records.get(id);
    const patch: { status?: TaskStatus; assignee?: string | null } = {};
    for (const name of fields) {
      const value = target.field === "linearIssueId" ? values[name] : record?.[name];
      if (value === undefined) continue;
      if (name === "assignee") {
        if (value !== task.assignee) patch.assignee = value;
      } else {
        const status = STATUSES.find((candidate) => TRACKER_STATUS[target.field][candidate] === value)!;
        if (status !== task.status) patch.status = status;
      }
    }
    steps.push(`${target.field} reports ${JSON.stringify(values)}, applied ${JSON.stringify(patch)}`);
    if (Object.keys(patch).length === 0) return;
    const changed = (await tasks.updateByTenantAndId(TENANT, created.id, patch))!;
    start(target.field === "linearIssueId" ? "mondayItemId" : "linearIssueId", changed);
  };

  const deleteRecord = async (target: Tracker) => {
    const link = (await current())[target.field];
    if (!link || !target.records.delete(link)) return;
    target.deletions += 1;
    target.lastDeletion = clock += 1;
    steps.push(`${target.field} record deleted`);
  };

  let savesLeft = 6;
  let changesLeft = 4;
  let expiries = 0;
  for (let turn = 0; ; turn += 1) {
    if (turn === 5_000) {
      problems.push("G4: the pushes did not settle");
      break;
    }
    await settle();
    const ready = waiting.filter((step) => !stopped.has(step.push));
    const moves: Array<() => Promise<void> | void> = ready.map((step) => () => {
      waiting.splice(waiting.indexOf(step), 1);
      const outcome = pick(step.outcomes);
      steps.push(`push ${step.push}: ${step.label} (${outcome})`);
      step.run(outcome);
    });
    if (savesLeft > 0) {
      for (let weight = 0; weight < Math.max(1, ready.length >> 1); weight += 1) {
        moves.push(async () => {
          savesLeft -= 1;
          await save();
        });
      }
    }
    for (const target of trackers) {
      if (target.reports.length > 0) moves.push(() => deliver(target));
      if (scenario.reports && changesLeft > 0 && random() < 0.3) {
        moves.push(async () => {
          changesLeft -= 1;
          await changeInTracker(target);
        });
      }
      if (scenario.deletions && random() < 0.03) moves.push(() => deleteRecord(target));
    }
    if (scenario.outages && ready.length > 0) {
      if (expiries < 2 && random() < 0.05) {
        moves.push(() => {
          expiries += 1;
          vi.setSystemTime(Date.now() + TRACKER_LINK_CLAIM_TTL_MS);
          steps.push("a claim lifetime passes");
        });
      }
      if (!exempt.stopped && random() < 0.03) {
        moves.push(() => {
          const victim = pick(ready).push;
          stopped.add(victim);
          exempt.stopped = true;
          steps.push(`push ${victim} stops`);
        });
      }
    }
    if (moves.length === 0) break;
    vi.setSystemTime(Date.now() + 100);
    await pick(moves)();
  }

  await settle();
  if (!exempt.stopped) {
    if (waiting.length > 0) problems.push(`G4: still waiting: ${waiting.map((step) => step.label).join(", ")}`);
    await Promise.all(results);
  }
  if (!scenario.outages && (exempt.stopped || exempt.expired || exempt.storage)) {
    problems.push("an outage happened in a scenario without outages");
  }

  const final = await current();
  for (const target of trackers) {
    const expected =
      target.field === "linearIssueId" ? mapAgencyTaskToLinear(final) : mapAgencyTaskToMonday(final);
    if (
      !exempt.expired &&
      !exempt.unknownCreate &&
      !exempt.storage &&
      target.creates > 1 + target.deletions
    ) {
      problems.push(`G5: ${target.creates} records created in ${target.field}`);
    }
    if (exempt.stopped || exempt.expired || exempt.unknownCreate || exempt.storage) continue;
    if (target.applied.some((applied, index) => index > 0 && applied < target.applied[index - 1]!)) {
      problems.push(`G2: an older copy reached ${target.field} after a newer one`);
    }
    const last = target.attempts.at(-1);
    if (last === undefined) {
      problems.push(`G3: nothing was sent to ${target.field}`);
      continue;
    }
    const link = final[target.field];
    const record = link ? target.records.get(link) : undefined;
    if (last.ok && target.lastDeletion < target.lastWrite && !sameFields(record, expected)) {
      problems.push(`G2: ${target.field} holds ${JSON.stringify(record)}, the Task maps to ${JSON.stringify(expected)}`);
    }
    // With reports, the tracker's own report may write the Task after a failed last push.
    if (!scenario.reports && !sameFields(last.sent, expected)) {
      problems.push(`G3: the last push to ${target.field} sent ${JSON.stringify(last.sent)}, the Task maps to ${JSON.stringify(expected)}`);
    }
  }
  return { problems, steps };
};

const SCENARIOS: Array<[string, Scenario]> = [
  ["saves of a linked Task", { linked: true, trackerFailures: false, deletions: false, reports: false, outages: false }],
  ["saves of a Task with no records yet", { linked: false, trackerFailures: false, deletions: false, reports: false, outages: false }],
  ["tracker failures and deleted records", { linked: false, trackerFailures: true, deletions: true, reports: false, outages: false }],
  ["changes made in the trackers, and the trackers' reports", { linked: true, trackerFailures: false, deletions: false, reports: true, outages: false }],
  ["stopped pushes, expired claims and storage failures", { linked: false, trackerFailures: true, deletions: true, reports: false, outages: true }],
];

describe("tracker pushes through seeded interleavings", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const only = process.env.TRACKER_PUSH_SEED;
  const seeds = only ? [Number(only)] : Array.from({ length: SEEDS }, (_, index) => index + 1);

  it.each(SCENARIOS)("keeps its promises: %s", async (_name, scenario) => {
    for (const seed of seeds) {
      const { problems, steps } = await runSchedule(seed, scenario);
      expect(problems, `seed ${seed}:\n${steps.join("\n")}`).toEqual([]);
    }
  });
});
