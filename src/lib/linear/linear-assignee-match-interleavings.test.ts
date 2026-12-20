import { AsyncLocalStorage } from "node:async_hooks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MondayClient, MondayItem } from "@/lib/monday-sync/monday-client";
import { syncTaskToMonday } from "@/lib/monday-sync/push-task-to-monday";
import { createInMemorySyncLogRepository as createMondayLogs } from "@/lib/monday-sync/sync-log-repository";
import type { Task } from "@/lib/tasks/schemas";
import {
  createInMemoryTaskRepository,
  LINEAR_FIELDS,
  TRACKER_LINK_CLAIM_TTL_MS,
  type LinearAssigneeMatch,
  type LinearField,
  type LinearReport,
  type LinearReportState,
  type LinearSeenAt,
  type TaskRepository,
  type TrackerLinkField,
} from "@/lib/tasks/task-repository";
import { applyLinearIssueUpdate, LinearPushUnderWayError } from "./apply-linear-webhook";
import {
  LinearClientError,
  LinearIssueNotFoundError,
  type LinearClient,
  type LinearIssue,
} from "./linear-client";
import { linearIssueUpdateEventSchema } from "./linear-webhook-schemas";
import { mapLinearIssueUpdate, type LinearOutboundIssue } from "./map-task";
import { syncTaskToLinear } from "./push-task-to-linear";
import { createInMemorySyncLogRepository } from "./sync-log-repository";
import { issueUpdatePayload, LINEAR_USERS } from "./testing/linear-webhook-fixtures";

// The Linear assignee match through seeded interleavings of saves, Monday.com
// events with their push to Linear, changes made in Linear and Linear's report
// of every assignee change, applied as the webhook applies them. Every write
// to an issue takes the issue's next version, which Linear's answer and its
// report of the write carry, and a report that arrives while a push of the
// Task to Linear is under way is sent again later. A push leaves the assignee
// out while Linear holds the Task's assignee by the saved match. Every storage
// call of a push or a delivery, every Linear call and every Linear answer
// waits until the seed's schedule releases it. Each write of the match and of
// Linear's versions, and each delivery's decision, is checked as it happens,
// against Linear's users, which never change here. A failure names its seed
// and lists its steps; set LINEAR_MATCH_SEED to run that seed alone.

type Scenario = { linked: boolean; linearFailures: boolean; deletions: boolean; outages: boolean };

type Step = { owner: number; label: string; outcomes: readonly string[]; run: (outcome: string) => void };

/**
 * The push a call belongs to: the order and Task of its last claim, the
 * match that claim said Linear holds, whether Linear carried out its last
 * call and whether that call sent the assignee, the issue's version Linear
 * answered it with, and the Linear user the answer showed on the issue.
 */
type Push = {
  push: number;
  claimOrder: number;
  claimed: Task | null;
  held: LinearAssigneeMatch | null;
  linearDone: boolean;
  sentAssignee: boolean;
  answered?: number;
  holder?: string | null;
};

type User = (typeof LINEAR_USERS)[keyof typeof LINEAR_USERS];

/** Linear's report of a write to an issue, at the issue's version after it. */
type Report = { issueId: string; assigneeId: string | null; previous: string | null; version: number; resends: number };

const TENANT = "tenant-a";
const SEEDS = 200;
// With outages, a report held this many times more is lost.
const RESENDS = 3;
// Linear's versions are its own clock, apart from AgencyOS's.
const VERSIONS_FROM = Date.parse("2026-12-10T09:00:00.000Z");
const versionDate = (version: number) => new Date(VERSIONS_FROM + version);
const USERS: readonly User[] = [LINEAR_USERS.alice, LINEAR_USERS.bob];
// Alice is also found by her display name "jdoe"; carol@agency.test is no Linear user.
const FOUND_BY: Record<string, readonly string[]> = {
  [LINEAR_USERS.alice.id]: ["jdoe", LINEAR_USERS.alice.name, LINEAR_USERS.alice.email],
  [LINEAR_USERS.bob.id]: [LINEAR_USERS.bob.name, LINEAR_USERS.bob.email],
};
const ASSIGNEES = [null, "jdoe", "alice@agency.test", "Bob Roe", "bob@agency.test", "carol@agency.test"];

/** The one Linear user a name finds, as Linear's users query answers the adapter. */
const userFor = (name: string): string | null => {
  const wanted = name.trim().toLowerCase();
  const found = USERS.filter((user) => FOUND_BY[user.id]!.some((candidate) => candidate.toLowerCase() === wanted));
  return found.length === 1 ? found[0]!.id : null;
};

const emailOf = (userId: string | null): string | null =>
  USERS.find((user) => user.id === userId)?.email ?? null;

/** What a push of `task` that Linear carried out, and that sent the assignee, saves. */
const matchFor = (task: Task): LinearAssigneeMatch =>
  task.assignee === null ? { name: null, userId: null } : { name: task.assignee, userId: userFor(task.assignee) };

const shown = (match: LinearAssigneeMatch | null | undefined): string =>
  match === undefined ? "nothing" : JSON.stringify(match);

const shownVersion = (version: Date | null | undefined): string =>
  version === undefined ? "nothing" : version === null ? "none" : String(version.getTime() - VERSIONS_FROM);

/** Whether Linear holds the assignee a push of `task` sent: no one, or the one Linear user the name finds. */
const keepsVersion = (task: Task): boolean => task.assignee === null || userFor(task.assignee) !== null;

const KINDS: ReadonlyArray<keyof LinearSeenAt> = ["issue", ...LINEAR_FIELDS];

type Versions = Record<keyof LinearSeenAt, Date | null>;

const versionsOf = (state: LinearReportState | null): Versions => ({
  issue: state?.seenAt ?? null,
  status: state?.fieldSeenAt.status ?? null,
  assignee: state?.fieldSeenAt.assignee ?? null,
});

const shownSeenAt = (seenAt: LinearSeenAt | undefined): string =>
  seenAt === undefined ? "nothing" : KINDS.map((kind) => `${kind} ${shownVersion(seenAt[kind])}`).join(", ");

const later = (left: Date | null, right: Date | undefined | null): Date | null =>
  right == null || (left !== null && left.getTime() >= right.getTime()) ? left : right;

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

const pushContext = new AsyncLocalStorage<Push>();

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
  const stored = createInMemoryTaskRepository();
  let taskId = "";
  let linearClaims = 0;
  let lastSavedBy = 0;

  const gated = <T,>(label: string, call: () => Promise<T>, done: (result: T, push?: Push) => void = () => undefined) =>
    new Promise<T>((resolve, reject) => {
      const push = pushContext.getStore();
      waiting.push({
        owner: push?.push ?? 0,
        label,
        outcomes: scenario.outages ? ["done", "done", "done", "done", "refused", "reply lost"] : ["done"],
        run: (outcome) => {
          if (outcome === "refused") {
            reject(new Error("storage unavailable"));
            return;
          }
          void call().then((result) => {
            done(result, push);
            if (outcome === "reply lost") reject(new Error("storage reply lost"));
            else resolve(result);
          });
        },
      });
    });

  const storedVersions = async (): Promise<Versions> =>
    versionsOf(taskId ? await stored.getLinearReportState(TENANT, taskId, new Date()) : null);

  /**
   * G3 for Linear's versions: only the push holding the claim writes them,
   * after Linear carried out its call, with that call's answer: the issue's
   * when Linear holds the assignee as the push meant it (the one it sent, or
   * for a push that left it out, the user the claim's match names) and the
   * status (always here: nothing changes an issue's status), the status's
   * always, and the assignee's only when the push sent the assignee and
   * Linear holds it. Each moves only forward, except that a link to a new
   * issue replaces them. A Linear report's write keeps its version for the
   * fields it sets or names, only forward, and never moves the issue's; any
   * other write moves none.
   */
  const checkVersions = (
    label: string,
    write: { field: TrackerLinkField; seenAt?: LinearSeenAt; push?: Push; link: boolean } | undefined,
    report: { linearReport: LinearReport; sets: readonly LinearField[] } | undefined,
    holder: boolean,
    before: Versions,
    after: Versions,
  ) => {
    const due: Versions = { ...before };
    if (write !== undefined) {
      const { field, seenAt, push, link } = write;
      const shown =
        push?.claimed != null &&
        (push.sentAssignee ? keepsVersion(push.claimed) : push.holder !== undefined && push.holder === push.held?.userId);
      const meant: Record<keyof LinearSeenAt, boolean> = {
        issue: shown,
        status: true,
        assignee: push?.sentAssignee === true && push.claimed != null && keepsVersion(push.claimed),
      };
      const answered = push?.answered === undefined ? undefined : versionDate(push.answered);
      for (const kind of KINDS) {
        const given = seenAt?.[kind];
        const expected = field === "linearIssueId" && push?.linearDone && meant[kind] ? answered : undefined;
        if (given !== undefined && shownVersion(given) !== shownVersion(expected)) {
          problems.push(`G3: ${label} passed ${kind} version ${shownVersion(given)} where ${shownVersion(expected)} was due`);
        }
        if (holder && given === undefined && expected !== undefined) {
          problems.push(`G3: ${label} of a push Linear carried out passed no ${kind} version`);
        }
        if (holder && field === "linearIssueId") due[kind] = link ? (given ?? null) : later(before[kind], given);
      }
    } else if (report !== undefined && holder) {
      const { linearReport, sets } = report;
      for (const field of [...sets, ...(linearReport.known ?? [])]) due[field] = later(due[field], linearReport.version);
    }
    for (const kind of KINDS) {
      if (shownVersion(after[kind]) !== shownVersion(due[kind])) {
        problems.push(`G3: ${label} left Linear's ${kind} version ${shownVersion(after[kind])} where ${shownVersion(due[kind])} was due`);
      }
    }
  };

  /**
   * Runs a storage call and checks what it did to the match and the
   * versions, and that no Task it answers carries one. A Linear report that
   * shows another user than the match names forgets it.
   */
  const checked = async <T,>(
    label: string,
    call: () => Promise<T>,
    write?: {
      field: TrackerLinkField;
      match: LinearAssigneeMatch | null | undefined;
      seenAt?: LinearSeenAt;
      link?: boolean;
      push?: Push;
    },
    report?: { linearReport: LinearReport; sets: readonly LinearField[] },
  ): Promise<T> => {
    const before = taskId ? await stored.getLinearAssigneeMatch(TENANT, taskId) : null;
    const versionsBefore = await storedVersions();
    const result = await call();
    const after = taskId ? await stored.getLinearAssigneeMatch(TENANT, taskId) : null;
    const versionsAfter = await storedVersions();
    const holder = result !== null;
    checkVersions(
      label,
      write === undefined ? undefined : { ...write, link: write.link === true },
      report,
      holder,
      versionsBefore,
      versionsAfter,
    );
    if (/linearAssignee|SeenAt/.test(JSON.stringify(result ?? null))) {
      problems.push(`G4: ${label} answered a Task carrying its Linear assignee match or version`);
    }
    const match = write?.match;
    if (write && match !== undefined) {
      const { field, push } = write;
      if (field !== "linearIssueId") problems.push(`G3: ${label} of a push to Monday.com passed ${shown(match)}`);
      if (match !== null && !push?.linearDone) problems.push(`G3: ${label} passed ${shown(match)} after a Linear call that failed`);
      if (match !== null && !push?.sentAssignee) problems.push(`G3: ${label} passed ${shown(match)} for a push that left the assignee out`);
      if (match !== null && push?.claimed && shown(match) !== shown(matchFor(push.claimed))) {
        problems.push(`G3: ${label} passed ${shown(match)} for a Task its claim answered as assigned ${JSON.stringify(push.claimed.assignee)}`);
      }
      if (holder && push && match !== null) {
        if (push.claimOrder < lastSavedBy) {
          problems.push(`G3: ${label} of a push that claimed the Task before the push that saved the match saved over it`);
        }
        lastSavedBy = push.claimOrder;
      }
    }
    const shows = report?.linearReport.assigneeId;
    const expected =
      holder && match !== undefined ? match : holder && shows !== undefined && before?.userId !== shows ? null : before;
    if (shown(after) !== shown(expected)) {
      problems.push(`G3: ${label} left the match ${shown(after)} where ${shown(expected)} was due`);
    }
    return result;
  };

  const tasks: TaskRepository = {
    ...stored,
    create: (input) => checked("create", () => stored.create(input)),
    listByTenantAndProject: (tenantId, projectId) =>
      checked("list", () => stored.listByTenantAndProject(tenantId, projectId)),
    getByTenantAndId: (tenantId, id) => checked("read", () => stored.getByTenantAndId(tenantId, id)),
    getByMondayItemId: (id) => checked("read by item", () => stored.getByMondayItemId(id)),
    getByLinearIssueId: (id) => checked("read by issue", () => stored.getByLinearIssueId(id)),
    updateByTenantAndId: (tenantId, id, patch, linearReport) =>
      checked(
        "update",
        () => stored.updateByTenantAndId(tenantId, id, patch, linearReport),
        undefined,
        linearReport === undefined
          ? undefined
          : { linearReport, sets: LINEAR_FIELDS.filter((field) => patch[field] !== undefined) },
      ),
    claimTrackerPush: (tenantId, id, field, claim) =>
      gated(
        `claim ${field}`,
        () => checked(`claim ${field}`, () => stored.claimTrackerPush(tenantId, id, field, claim)),
        (claimed, push) => {
          if (claimed === null || push === undefined || field !== "linearIssueId") return;
          push.claimOrder = linearClaims += 1;
          push.claimed = claimed.task;
          push.held = claimed.assigneeMirrored;
          push.linearDone = false;
        },
      ),
    markTrackerPushPending: (tenantId, id, field, now) =>
      gated(`mark ${field}`, () => checked(`mark ${field}`, () => stored.markTrackerPushPending(tenantId, id, field, now))),
    finishTrackerPush: (tenantId, id, field, token, match, statusRevision, seenAt) => {
      const push = pushContext.getStore();
      return gated(`finish ${field} with ${shown(match)} and versions ${shownSeenAt(seenAt)}`, () =>
        checked(
          `finish ${field}`,
          () => stored.finishTrackerPush(tenantId, id, field, token, match, statusRevision, seenAt),
          { field, match, seenAt, push },
        ),
      );
    },
    completeTrackerLink: (tenantId, id, field, token, link, match, statusRevision, seenAt) => {
      const push = pushContext.getStore();
      return gated(`link ${field} with ${shown(match)} and versions ${shownSeenAt(seenAt)}`, () =>
        checked(
          `link ${field}`,
          () => stored.completeTrackerLink(tenantId, id, field, token, link, match, statusRevision, seenAt),
          { field, match, seenAt, link: true, push },
        ),
      );
    },
  };

  const issues = new Map<string, string | null>();
  const reports: Report[] = [];
  let issueIds = 0;
  let versions = 0;
  const newIssueId = () => `00000000-0000-4000-8000-${String((issueIds += 1)).padStart(12, "0")}`;
  /** A write to an issue: it takes the next version, and Linear reports a change of assignee. */
  const assign = (issueId: string, assigneeId: string | null): number => {
    const previous = issues.get(issueId) ?? null;
    const version = (versions += 1);
    issues.set(issueId, assigneeId);
    if (assigneeId !== previous) reports.push({ issueId, assigneeId, previous, version, resends: 0 });
    return version;
  };

  const send = (kind: "create" | "update", id: string | null, input: Partial<LinearOutboundIssue>) =>
    new Promise<LinearIssue>((resolve, reject) => {
      const push = pushContext.getStore()!;
      const sent = Object.hasOwn(input, "assignee");
      const requested = sent ? (input.assignee ?? null) : undefined;
      waiting.push({
        owner: push.push,
        label: `${kind} reaches Linear, ${sent ? `assigning ${JSON.stringify(requested)}` : "leaving the assignee out"}`,
        outcomes: scenario.linearFailures
          ? ["ok", "ok", "ok", "refused", "unknown, applied", "unknown, not applied"]
          : ["ok"],
        run: (outcome) => {
          // As the adapter: a name no single Linear user has leaves the issue's
          // assignee alone, and so does an update that sends no assignee.
          const matched = typeof requested === "string" ? userFor(requested) : undefined;
          const issueId = id ?? newIssueId();
          const gone = kind === "update" && !issues.has(issueId);
          let version: number | undefined;
          let holder: string | null = null;
          if (!gone && (outcome === "ok" || outcome === "unknown, applied")) {
            version = assign(issueId, requested === null ? null : (matched ?? issues.get(issueId) ?? null));
            holder = issues.get(issueId) ?? null;
          }
          const error = gone
            ? new LinearIssueNotFoundError("Linear issue is in the trash.")
            : outcome === "refused"
              ? new LinearClientError("Linear did not carry out the request.", { status: 400, outcome: "not_performed" })
              : outcome.startsWith("unknown")
                ? new LinearClientError("Linear request failed (503)", { status: 503, outcome: "unknown" })
                : null;
          waiting.push({
            owner: push.push,
            label: `Linear answers the ${kind}`,
            outcomes: ["ok"],
            run: () => {
              push.linearDone = error === null;
              push.sentAssignee = sent;
              push.answered = error === null ? version : undefined;
              push.holder = error === null ? holder : undefined;
              if (error) {
                reject(error);
                return;
              }
              // Nothing here changes an issue's status, so Linear holds the one AgencyOS sent first. As the
              // adapter answers: the AgencyOS name it assigned, or else the email of the user Linear holds.
              resolve({
                title: input.title ?? "",
                description: input.description ?? "",
                id: issueId,
                status: "unstarted",
                assignee: typeof requested === "string" && matched !== null ? requested : emailOf(holder),
                assigneeId: holder,
                ...(matched === undefined ? {} : { matchedAssigneeId: matched }),
                updatedAt: versionDate(version!),
              });
            },
          });
        },
      });
    });

  const linear: LinearClient = {
    findUserId: async () => {
      problems.push("a push asked Linear's users query");
      return null;
    },
    createIssue: (input) => send("create", null, input),
    updateIssue: (id, input) => send("update", id, input),
  };
  let items = 0;
  const monday: MondayClient = {
    readItem: async () => {
      throw new Error("not read by a push");
    },
    createItem: async (input) => ({ ...input, id: String(2_000_000_000 + (items += 1)) }),
    updateItem: async (id, input) => ({ ...(input as MondayItem), id }),
  };
  const linearLogs = createInMemorySyncLogRepository();
  const toLinear = syncTaskToLinear({ tasks, syncLogs: linearLogs, getLinear: () => linear });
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
  taskId = created.id;
  if (scenario.linked) {
    const issueId = newIssueId();
    issues.set(issueId, null);
    await tasks.updateByTenantAndId(TENANT, taskId, { linearIssueId: issueId, mondayItemId: "1999999999" });
  }
  const current = async () => (await stored.getByTenantAndId(TENANT, taskId))!;

  let pushes = 0;
  const running: Array<Promise<unknown>> = [];
  const deliveries: Array<Promise<unknown>> = [];
  const start = (field: TrackerLinkField, copy: Task) => {
    pushes += 1;
    const push: Push = { push: pushes, claimOrder: 0, claimed: null, held: null, linearDone: false, sentAssignee: false };
    const sync = field === "linearIssueId" ? toLinear : toMonday;
    running.push(
      pushContext.run(push, () => sync(copy)).catch((error: unknown) => {
        problems.push(`push ${push.push} threw ${String(error)}`);
      }),
    );
    steps.push(`push ${pushes} to ${field}`);
  };

  let saves = 0;
  const save = async () => {
    saves += 1;
    const patch = { assignee: pick(ASSIGNEES), ...(random() < 0.5 ? { title: `T${saves}` } : {}) };
    const saved = (await tasks.updateByTenantAndId(TENANT, taskId, patch))!;
    steps.push(`save ${saves} ${JSON.stringify(patch)}`);
    // A push may be given a copy older than the Task its claim answers.
    const copy = random() < 0.2 ? created : saved;
    start("linearIssueId", copy);
    start("mondayItemId", copy);
  };

  // As the Monday.com webhook does: the Task takes the change, and only Linear is pushed.
  const mondayEvent = async () => {
    const patch = { assignee: pick(ASSIGNEES) };
    const changed = (await tasks.updateByTenantAndId(TENANT, taskId, patch))!;
    steps.push(`Monday.com changed the Task: ${JSON.stringify(patch)}`);
    start("linearIssueId", changed);
  };

  const changeInLinear = async () => {
    const link = (await current()).linearIssueId;
    if (link === null || !issues.has(link)) return;
    const user = pick([null, ...USERS]);
    assign(link, user?.id ?? null);
    steps.push(`changed in Linear: assigned ${user?.name ?? "no one"}`);
  };

  const deleteInLinear = async () => {
    const link = (await current()).linearIssueId;
    if (link === null || !issues.delete(link)) return;
    steps.push("the issue was deleted in Linear");
  };

  // As the Linear webhook does: the Task is read under the event's claim, the
  // change applied through the repository, and only Monday.com is pushed.
  let delivered = 0;
  const deliver = async () => {
    const report = reports.shift()!;
    const delivery = (delivered += 1);
    const task = await tasks.getByTenantAndId(TENANT, taskId);
    if (task === null || task.linearIssueId !== report.issueId) return;
    const user = USERS.find((candidate) => candidate.id === report.assigneeId) ?? null;
    const version = versionDate(report.version);
    const event = linearIssueUpdateEventSchema.parse(
      issueUpdatePayload({
        issueId: report.issueId,
        assignee: user,
        updatedFrom: { assigneeId: report.previous },
        updatedAt: version.toISOString(),
      }),
    );
    const asked: string[] = [];
    let read: LinearAssigneeMatch | null | undefined;
    // What the delivery found of Linear's version and claim, read by read.
    const states: Array<LinearReportState | null> = [];
    const inbound: TaskRepository = {
      ...tasks,
      getLinearReportState: async (tenantId, id, now) => {
        const state = await stored.getLinearReportState(tenantId, id, now);
        states.push(state);
        return state;
      },
      getLinearAssigneeMatch: (tenantId, id) => {
        const answer = gated(`delivery ${delivery} reads the match`, () => stored.getLinearAssigneeMatch(tenantId, id));
        answer.then(
          (value) => {
            read = value;
          },
          () => undefined,
        );
        return answer;
      },
    };
    let result: Awaited<ReturnType<typeof applyLinearIssueUpdate>>;
    try {
      result = await applyLinearIssueUpdate({
        event,
        task,
        tasks: inbound,
        syncLogs: linearLogs,
        findUserId: async (name) => {
          asked.push(name);
          return userFor(name);
        },
      });
    } catch (error) {
      if (!(error instanceof LinearPushUnderWayError)) throw error;
      steps.push(`delivery ${delivery}: a push to Linear is under way; asked Linear ${asked.length} times`);
      // Linear sends it again later, behind what it sends meanwhile; with outages a resend can be lost.
      if (!scenario.outages || report.resends < RESENDS) reports.push({ ...report, resends: report.resends + 1 });
      return;
    }
    steps.push(
      `delivery ${delivery}: Linear assigned ${user?.name ?? "no one"} at version ${report.version} to the Task assigned ${JSON.stringify(task.assignee)}; found ${states.map((state) => shownVersion(state?.seenAt)).join(", ") || "no version read"}; read ${shown(read)}; asked Linear ${asked.length} times; ${result.outcome}, applied ${JSON.stringify(result.patch)}`,
    );

    // G1: a delivery not newer than the version the last push stored is
    // ignored, asks nothing and reads no match. One the version check refused
    // later is ignored too, and decides nothing.
    const [first] = states;
    const notNewer = first?.seenAt != null && first.seenAt.getTime() >= version.getTime();
    if (notNewer && (result.outcome !== "ignored" || asked.length > 0 || read !== undefined)) {
      problems.push(`G1: delivery ${delivery}, no newer than version ${shownVersion(first?.seenAt)}, was ${result.outcome}, asked Linear ${asked.length} times and read ${shown(read)}`);
    }
    if (result.outcome === "ignored") return;

    const candidate = mapLinearIssueUpdate(event, task).patch.assignee;
    if (typeof candidate === "string" && user !== null && task.assignee !== null) {
      const known = read?.name === task.assignee;
      const dropped = result.patch.assignee === undefined;
      // Before the match was saved, the users query alone decided this.
      if (dropped !== (userFor(task.assignee) === user.id)) {
        problems.push(`G1: delivery ${delivery} ${dropped ? "dropped" : "applied"} ${user.name} for a Task assigned ${JSON.stringify(task.assignee)}`);
      }
      if (dropped && asked.length === 0 && !(known && read?.userId === user.id)) {
        problems.push(`G1: delivery ${delivery} dropped ${user.name} without asking Linear or a saved match for that user`);
      }
      if (known && asked.length > 0) {
        problems.push(`G2: delivery ${delivery} asked Linear although the saved match is for the Task's assignee`);
      }
      if (!known && asked.length !== 1) {
        problems.push(`G5: delivery ${delivery} asked Linear ${asked.length} times without a saved match for the Task's assignee`);
      }
    } else if (read !== undefined || asked.length > 0) {
      problems.push(`delivery ${delivery} read the match or asked Linear for an event that needs neither`);
    }
    if (Object.keys(result.patch).length > 0) start("mondayItemId", await current());
  };

  let savesLeft = 6;
  let mondayEventsLeft = 2;
  let changesLeft = 4;
  let expiries = 0;
  for (let turn = 0; ; turn += 1) {
    if (turn === 5_000) {
      problems.push("the pushes and deliveries did not settle");
      break;
    }
    await settle();
    const ready = waiting.filter((step) => !stopped.has(step.owner));
    const moves: Array<() => Promise<void> | void> = ready.map((step) => () => {
      waiting.splice(waiting.indexOf(step), 1);
      const outcome = pick(step.outcomes);
      steps.push(`${step.owner ? `push ${step.owner}` : "webhook"}: ${step.label} (${outcome})`);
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
    if (mondayEventsLeft > 0 && random() < 0.2) {
      moves.push(async () => {
        mondayEventsLeft -= 1;
        await mondayEvent();
      });
    }
    if (changesLeft > 0 && random() < 0.3) {
      moves.push(async () => {
        changesLeft -= 1;
        await changeInLinear();
      });
    }
    if (scenario.deletions && random() < 0.03) moves.push(deleteInLinear);
    // A delivery waits on its gated read, so it runs beside the schedule.
    if (reports.length > 0) moves.push(() => void deliveries.push(deliver()));
    if (scenario.outages && ready.length > 0) {
      if (expiries < 2 && random() < 0.05) {
        moves.push(() => {
          expiries += 1;
          vi.setSystemTime(Date.now() + TRACKER_LINK_CLAIM_TTL_MS);
          steps.push("a claim lifetime passes");
        });
      }
      const pushSteps = ready.filter((step) => step.owner > 0);
      if (stopped.size === 0 && pushSteps.length > 0 && random() < 0.03) {
        moves.push(() => {
          const victim = pick(pushSteps).owner;
          stopped.add(victim);
          steps.push(`push ${victim} stops`);
        });
      }
    }
    if (moves.length === 0) break;
    vi.setSystemTime(Date.now() + 100);
    await pick(moves)();
  }

  await settle();
  await Promise.all(deliveries.map((delivery) => delivery.catch((error: unknown) => {
    problems.push(`a delivery threw ${String(error)}`);
  })));
  if (stopped.size === 0) {
    if (waiting.length > 0) problems.push(`still waiting: ${waiting.map((step) => step.label).join(", ")}`);
    await Promise.all(running);
  }
  return { problems, steps };
};

const SCENARIOS: Array<[string, Scenario]> = [
  ["a linked Task", { linked: true, linearFailures: false, deletions: false, outages: false }],
  [
    "a Task with no issue yet, Linear failures and deleted issues",
    { linked: false, linearFailures: true, deletions: true, outages: false },
  ],
  [
    "stopped pushes, expired claims and storage failures",
    { linked: true, linearFailures: true, deletions: true, outages: true },
  ],
];

describe("the Linear assignee match through seeded interleavings", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const only = process.env.LINEAR_MATCH_SEED;
  const seeds = only ? [Number(only)] : Array.from({ length: SEEDS }, (_, index) => index + 1);

  it.each(SCENARIOS)("keeps its promises: %s", async (_name, scenario) => {
    for (const seed of seeds) {
      const { problems, steps } = await runSchedule(seed, scenario);
      expect(problems, `seed ${seed}:\n${steps.join("\n")}`).toEqual([]);
    }
  });
});
