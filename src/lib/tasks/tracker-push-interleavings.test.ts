import { AsyncLocalStorage } from "node:async_hooks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findIntegrationError } from "@/lib/integrations/errors";
import { applyLinearIssueUpdate, LinearPushUnderWayError } from "@/lib/linear/apply-linear-webhook";
import {
  LinearClientError,
  LinearIssueNotFoundError,
  type LinearClient,
  type LinearIssue,
} from "@/lib/linear/linear-client";
import { linearIssueUpdateEventSchema } from "@/lib/linear/linear-webhook-schemas";
import { mapAgencyTaskToLinear } from "@/lib/linear/map-task";
import { syncTaskToLinear } from "@/lib/linear/push-task-to-linear";
import { createInMemorySyncLogRepository as createLinearLogs } from "@/lib/linear/sync-log-repository";
import { issueUpdatePayload, LINEAR_STATES, LINEAR_USERS } from "@/lib/linear/testing/linear-webhook-fixtures";
import { applyMondayWebhook } from "@/lib/monday-sync/apply-monday-webhook";
import { mapAgencyTaskToMonday, mondayFieldChange, type MondayItemStatus } from "@/lib/monday-sync/map-task";
import {
  MondayClientError,
  type MondayClient,
  type MondayItem,
  type MondayItemSnapshot,
} from "@/lib/monday-sync/monday-client";
import { mondayItemEventSchema } from "@/lib/monday-sync/monday-webhook-schemas";
import { syncTaskToMonday } from "@/lib/monday-sync/push-task-to-monday";
import { createInMemorySyncLogRepository as createMondayLogs } from "@/lib/monday-sync/sync-log-repository";
import { BOARD, columnChangeEvent, statusChangeEvent } from "@/lib/monday-sync/testing/monday-webhook-fixtures";
import type { Task, TaskStatus } from "./schemas";
import {
  createInMemoryTaskRepository,
  TRACKER_LINK_CLAIM_TTL_MS,
  type LinearSeenAt,
  type TaskRepository,
  type TaskUpdateRecord,
  type TrackerLinkField,
} from "./task-repository";

// Pushes of one Task to both trackers through seeded interleavings. Every
// claim, mark, finish and link, every tracker call and every tracker answer
// waits until the seed's schedule releases it, among saves, tracker failures,
// records deleted in a tracker, changes made in a tracker (to a status
// AgencyOS has no equivalent for too) and the tracker's reports of every
// change. The inbound handlers apply the reports in the order each tracker
// sent them, but a report's Linear lookup, Monday.com item read and storage
// writes wait on the schedule too, so a report can land after the echo of a
// later push. Every write to a Linear issue takes the issue's next version,
// which Linear's answer to a push and its report of the write carry; a Linear
// report that arrives while a push of the Task to Linear is under way is sent
// again once that push is done, as Linear's resend a minute later finds it,
// behind the reports sent meanwhile (with outages, at most three times, and
// then it is lost). Each run checks what the pushes promise: one push in
// flight per tracker (G1), copies in order and, without reports, each tracker
// on the Task once its last push succeeded (G2) and that push sending the Task
// (G3), that everything settles (G4), one record per tracker (G5), no push
// throwing (G6), a status, or a Linear assignee, left out only while the
// tracker holds it (G7), and that an update sends the status exactly when the
// tracker has not taken or held the Task's status as claimed, and the
// assignee to Linear exactly when Linear has not taken the Task's assignee as
// claimed, by the rule (G8). A report of a status AgencyOS has no equivalent
// for asks for a hold, unless it is older than a status AgencyOS knows, and
// the hold is made exactly when the Task is still linked to the record that
// reported it and neither the Task's status nor the revision kept for that
// tracker has moved since the report arrived, and, for Linear, no push to it
// holds a live claim and the report is newer than the versions AgencyOS
// stored (G10). Linear's report of
// a push's own write never changes a field once that push stored the version
// of its write for that field (G11), and no Linear report changes the Task or
// holds a status while a push to Linear holds a live claim (G12). Then one
// more save of another field goes to both trackers with nothing failing, and
// every tracker must hold the Task's status and assignee, unless it holds a
// status AgencyOS has no equivalent for that AgencyOS held after the Task's
// last status change, or Monday.com differs only in values its reports set
// on the Task after the last push to it took the claim, when it no longer
// held them: a report whose item read saw the item as it was before that push
// wrote it, a known gap (G9). A failure names its seed and lists its steps;
// set TRACKER_PUSH_SEED to run that seed alone.

type Fields = { title: string; description: string; status: string; assignee: string | null };

type Scenario = {
  linked: boolean;
  trackerFailures: boolean;
  deletions: boolean;
  /** Changes made in the trackers, and each tracker's report of every change to it. */
  reports: boolean;
  /** Changes made in a tracker may set a status AgencyOS has no equivalent for. */
  trackerOnly?: boolean;
  /** Pushes stopped mid-flight, claims outliving their lifetime, failed storage calls. */
  outages: boolean;
};

type Step = { push: number; label: string; outcomes: readonly string[]; run: (outcome: string) => void };

/**
 * A change the tracker reports: Linear sends one per change, Monday.com one
 * per column. `by` is the push that made the change, 0 for a change made in
 * the tracker; `version` is the Linear issue's version after it. A report
 * Linear sends again waits for the push it found under way, which holds the
 * claim with the token `after` until it is done.
 */
type Report = {
  id: string;
  fields: Array<"status" | "assignee">;
  values: Fields;
  by: number;
  version?: number;
  resends: number;
  after?: string;
};

type Tracker = {
  field: TrackerLinkField;
  records: Map<string, Fields>;
  ids: number;
  inFlight: number;
  creates: number;
  deletions: number;
  /**
   * `status` is the tracker status of the Task the push claimed, which an
   * update leaves out once the tracker holds it, and `assignee` its assignee,
   * which an update to Linear leaves out once Linear took it.
   */
  attempts: Array<{
    push: number;
    revision: number;
    statusRevision: number;
    sent: Partial<Fields>;
    status: string;
    assignee: string | null;
    ok?: boolean;
    /** The tracker failed the call without saying whether it carried it out. */
    unknown?: boolean;
    /** For Linear: the issue's version after this write. */
    version?: number;
  }>;
  /**
   * The status revision of the Task whose status this tracker holds as far as
   * AgencyOS can know, by the rule the pushes follow: the last push to it
   * that sent the status, that the tracker carried out and said so, and that
   * dropped its claim or linked its record afterwards; or the last hold of a
   * status the tracker reported that AgencyOS has no equivalent for, at the
   * status revision the Task had when that report arrived, whichever was
   * stored last. A status the tracker reported that AgencyOS maps sets
   * nothing. Undefined before the first.
   */
  keptAt?: number;
  /**
   * For Linear: the assignee Linear took from AgencyOS as far as AgencyOS can
   * know, by the rule the pushes follow: the last push to Linear that sent
   * the assignee, that Linear carried out and said whom it matched (no one,
   * or one Linear user), and that dropped its claim or linked its issue
   * afterwards; forgotten (undefined) by a Linear report of the assignee,
   * not left out as older, that shows another user.
   */
  assigneeTaken?: string | null;
  /** For Linear: the version of the write of the push that set `assigneeTaken`. */
  assigneeTakenAt?: number;
  /**
   * For Linear: the newest version of the issue's assignee AgencyOS knows,
   * from the pushes that sent the assignee and the reports AgencyOS took of
   * it. Linear holds `assigneeTaken` only while it is no newer than
   * `assigneeTakenAt`.
   */
  assigneeKnownAt?: number;
  /** The revision of the Task each applied push was claimed at, in the order the tracker applied them. */
  applied: number[];
  lastWrite: number;
  lastDeletion: number;
  reports: Report[];
};

const TENANT = "tenant-a";
const NO_FIELDS: Fields = { title: "", description: "", status: "", assignee: null };
// Linear's versions are its own clock, apart from AgencyOS's.
const LINEAR_VERSIONS_FROM = Date.parse("2026-12-10T09:00:00.000Z");
const linearVersion = (version: number) => new Date(LINEAR_VERSIONS_FROM + version);
// With outages, a Linear report held this many times more is lost.
const RESENDS = 3;
const SEEDS = 200;
const STATUSES: readonly TaskStatus[] = ["todo", "in_progress", "done"];
const ASSIGNEES = [null, LINEAR_USERS.alice.email, LINEAR_USERS.bob.email];
const TRACKER_STATUS: Record<TrackerLinkField, Record<TaskStatus, string>> = {
  linearIssueId: { todo: "unstarted", in_progress: "started", done: "completed" },
  mondayItemId: { todo: "not_started", in_progress: "working_on_it", done: "done" },
};
const TRACKER_ONLY_STATUS: Record<TrackerLinkField, string> = { linearIssueId: "canceled", mondayItemId: "stuck" };
const MONDAY_LABELS: Record<string, string> = {
  not_started: "Not started",
  working_on_it: "Working on it",
  done: "Done",
  stuck: "Stuck",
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

/** The Linear user a name or email finds, as Linear's users query answers it. */
const linearUserId = (name: string): string | null =>
  Object.values(LINEAR_USERS).find((user) => user.email === name || user.name === name)?.id ?? null;

/**
 * The push a call belongs to, the revision of the Task its last claim
 * answered, the status revision, status and assignee of that Task, and the
 * revision and assignee the tracker held then by the rule (Tracker.keptAt,
 * Tracker.assigneeTaken).
 */
type PushContext = {
  push: number;
  revision: number;
  statusRevision: number;
  status: TaskStatus;
  assignee: string | null;
  keptAtClaim?: number;
  assigneeTakenAtClaim?: string | null;
  /** Linear held `assigneeTakenAtClaim` at the claim: no later version of the assignee was known. */
  assigneeCurrentAtClaim?: boolean;
};

const pushContext = new AsyncLocalStorage<PushContext>();

const settle = async () => {
  for (let turn = 0; turn < 8; turn += 1) await new Promise((resolve) => setImmediate(resolve));
};

const runSchedule = async (seed: number, scenario: Scenario) => {
  const random = seeded(seed);
  const pick = <T,>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
  const steps: string[] = [];
  const problems: string[] = [];
  // G7 and G8 problems, which a push that outlived its claim can cause (checked at the end).
  const leftOut: string[] = [];
  const misjudged: string[] = [];
  const waiting: Step[] = [];
  const stopped = new Set<number>();
  const exempt = {
    stopped: false,
    expired: false,
    unknownCreate: false,
    storage: false,
    lostReport: false,
    staleHold: false,
  };
  // Set for the last round: one more save, with no failures, outages or changes in the trackers.
  let finalRound = false;

  // Every stored version of the Task gets the next revision, and the next
  // status revision when its status changed.
  const revisions = new WeakMap<Task, number>();
  const statusRevisions = new WeakMap<Task, number>();
  let revision = 0;
  let statusRevision = 0;
  let lastStatus: TaskStatus | null = null;
  const numbered = <T extends Task | null>(task: T): T => {
    if (task === null) return task;
    revisions.set(task, (revision += 1));
    if (lastStatus !== null && task.status !== lastStatus) statusRevision += 1;
    lastStatus = task.status;
    statusRevisions.set(task, statusRevision);
    return task;
  };
  const stored = createInMemoryTaskRepository();
  const holders = new Map<TrackerLinkField, string>();
  // The trackers whose claim the store holds: unlike `holders`, an expired
  // claim stays here until a push replaces it.
  const storedClaims = new Set<TrackerLinkField>();
  // The record each tracker's link names, as stored.
  const linkedTo = new Map<TrackerLinkField, string | null>();
  // Every write to a Linear issue takes the next version; a push's finish or
  // link stores the version of its own write for each field when Linear's
  // answer allows it.
  let linearVersions = 0;
  const storedVersions: Record<"status" | "assignee", Set<number>> = { status: new Set(), assignee: new Set() };
  // Fields a Monday.com report set on the Task to a value Monday.com no longer
  // held, since a push to Monday.com last took the claim.
  const staleMondayFields = new Set<keyof Fields>();

  const gated = <T,>(
    label: string,
    call: () => Promise<T>,
    done: (result: T, push: PushContext | undefined) => void,
    outcomes: readonly string[] = scenario.outages && !finalRound
      ? ["done", "done", "done", "done", "done", "refused", "reply lost"]
      : ["done"],
  ) =>
    new Promise<T>((resolve, reject) => {
      const push = pushContext.getStore();
      waiting.push({
        push: push?.push ?? 0,
        label,
        outcomes,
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
  const trackerOf = (field: TrackerLinkField) => (field === "linearIssueId" ? linearTracker : mondayTracker);

  // Called once a push's finish or link is stored: the tracker took the status
  // this push sent, if its last attempt sent one and was answered as carried out.
  const accept = (field: TrackerLinkField, push: PushContext | undefined) => {
    const target = trackerOf(field);
    const attempt = target.attempts.findLast((candidate) => candidate.push === push?.push);
    if (attempt?.ok && attempt.sent.status !== undefined) target.keptAt = attempt.statusRevision;
    if (target === linearTracker && attempt?.ok && Object.hasOwn(attempt.sent, "assignee")) {
      const sent = attempt.sent.assignee ?? null;
      target.assigneeTaken = sent === null || linearUserId(sent) !== null ? sent : undefined;
      target.assigneeTakenAt = attempt.version;
      // Only a push whose answer showed the assignee it sent keeps the assignee's version.
      if (attempt.version !== undefined && target.assigneeTaken !== undefined) {
        target.assigneeKnownAt = Math.max(target.assigneeKnownAt ?? 0, attempt.version);
      }
    }
    // An update that sent the assignee and that Linear may have carried out leaves AgencyOS not knowing which it holds.
    if (target === linearTracker && attempt?.unknown && Object.hasOwn(attempt.sent, "assignee")) target.assigneeTaken = undefined;
  };

  /** Notes the versions a push's finish or link stored with it. */
  const storeVersion = (field: TrackerLinkField, seenAt: LinearSeenAt | undefined) => {
    if (field !== "linearIssueId") return;
    for (const name of ["status", "assignee"] as const) {
      const at = seenAt?.[name];
      if (at !== undefined) storedVersions[name].add(at.getTime() - LINEAR_VERSIONS_FROM);
    }
  };

  const tasks: TaskRepository = {
    ...stored,
    create: async (input) => numbered(await stored.create(input)),
    updateByTenantAndId: async (tenantId, id, patch, linearReport) => {
      const updated = await stored.updateByTenantAndId(tenantId, id, patch, linearReport);
      // A Linear report's write that only keeps its versions stores no new revision of the Task.
      return linearReport !== undefined && Object.keys(patch).length === 0 ? updated : numbered(updated);
    },
    claimTrackerPush: (tenantId, id, field, claim) =>
      gated(`claim ${field}`, () => stored.claimTrackerPush(tenantId, id, field, claim), (claimed, push) => {
        if (claimed === null) return;
        if (holders.has(field)) exempt.expired = true;
        holders.set(field, claim.token);
        // The push whose expired claim this one replaced may have sent Linear an assignee it saved nothing of.
        const replacedExpired = storedClaims.has(field);
        storedClaims.add(field);
        if (field === "mondayItemId") staleMondayFields.clear();
        if (push) {
          push.revision = revisions.get(claimed.task)!;
          push.statusRevision = statusRevisions.get(claimed.task)!;
          push.status = claimed.task.status;
          push.assignee = claimed.task.assignee;
          push.keptAtClaim = trackerOf(field).keptAt;
          push.assigneeTakenAtClaim = trackerOf(field).assigneeTaken;
          const { assigneeTakenAt, assigneeKnownAt } = trackerOf(field);
          push.assigneeCurrentAtClaim =
            !replacedExpired &&
            assigneeTakenAt !== undefined &&
            (assigneeKnownAt === undefined || assigneeKnownAt <= assigneeTakenAt);
        }
      }),
    markTrackerPushPending: (tenantId, id, field, now) =>
      gated(`mark ${field}`, () => stored.markTrackerPushPending(tenantId, id, field, now), () => undefined),
    finishTrackerPush: (tenantId, id, field, token, linearAssignee, sentStatus, linearSeenAt) =>
      gated(
        `finish ${field}`,
        () => stored.finishTrackerPush(tenantId, id, field, token, linearAssignee, sentStatus, linearSeenAt),
        (finished, push) => {
          if (finished === null) return;
          holders.delete(field);
          storedClaims.delete(field);
          accept(field, push);
          storeVersion(field, linearSeenAt);
        },
      ),
    completeTrackerLink: (tenantId, id, field, token, link, linearAssignee, sentStatus, linearSeenAt) =>
      gated(
        `link ${field}`,
        () => stored.completeTrackerLink(tenantId, id, field, token, link, linearAssignee, sentStatus, linearSeenAt),
        (task, push) => {
          if (task === null) return;
          numbered(task);
          linkedTo.set(field, task[field]);
          holders.delete(field);
          storedClaims.delete(field);
          accept(field, push);
          storeVersion(field, linearSeenAt);
        },
      ),
  };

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
  const report = (target: Tracker, id: string, before: Fields, after: Fields, by: number, version?: number) => {
    if (!scenario.reports) return;
    const fields = (["status", "assignee"] as const).filter((name) => before[name] !== after[name]);
    if (fields.length === 0) return;
    if (target === linearTracker) target.reports.push({ id, fields: [...fields], values: after, by, version, resends: 0 });
    else for (const name of fields) target.reports.push({ id, fields: [name], values: after, by, resends: 0 });
  };

  const send = (target: Tracker, kind: "create" | "update", id: string | null, sent: Partial<Fields>) =>
    new Promise<Fields & { id: string }>((resolve, reject) => {
      const push = pushContext.getStore()!;
      if (target.inFlight > 0 && !exempt.expired) {
        problems.push(`G1: two pushes in flight to ${target.field}`);
      }
      target.inFlight += 1;
      const status = TRACKER_STATUS[target.field][push.status];
      const attempt: Tracker["attempts"][number] = {
        push: push.push,
        revision: push.revision,
        statusRevision: push.statusRevision,
        sent,
        status,
        assignee: push.assignee,
      };
      target.attempts.push(attempt);
      if (kind === "update" && target === linearTracker) {
        // G8: Linear holds the Task's assignee as claimed, by the rule, exactly when the update leaves it out.
        const taken =
          push.assigneeTakenAtClaim !== undefined && push.assigneeTakenAtClaim === push.assignee && push.assigneeCurrentAtClaim === true;
        if (taken === Object.hasOwn(sent, "assignee")) {
          misjudged.push(
            `G8: push ${push.push} ${taken ? "sent" : "left out"} the assignee ${String(push.assignee)} to Linear, which ${taken ? "had" : "had not"} taken it (taken ${String(push.assigneeTakenAtClaim)})`,
          );
        }
        // G7: without reports, Linear holds the assignee a push leaves out.
        const holding = target.records.get(id!)?.assignee;
        if (!scenario.reports && !Object.hasOwn(sent, "assignee") && holding !== undefined && holding !== push.assignee) {
          leftOut.push(`G7: a push to Linear left out the assignee ${String(push.assignee)} while Linear held ${String(holding)}`);
        }
      }
      if (kind === "update") {
        // G8: the tracker holds the Task's status as claimed, by the rule, exactly when the update leaves it out.
        const held = push.keptAtClaim === push.statusRevision;
        if (held !== (sent.status === undefined)) {
          misjudged.push(
            `G8: push ${push.push} ${held ? "sent" : "left out"} the status to ${target.field}, which ${held ? "held" : "did not hold"} it at status revision ${push.statusRevision} (kept ${String(push.keptAtClaim)})`,
          );
        }
        // G7: without reports, the tracker holds the status a push leaves out.
        const holding = target.records.get(id!)?.status;
        if (!scenario.reports && sent.status === undefined && holding !== undefined && holding !== status) {
          leftOut.push(`G7: a push to ${target.field} left out the status ${status} while the tracker held ${holding}`);
        }
      }
      waiting.push({
        push: push.push,
        label: `${kind} reaches ${target.field}`,
        outcomes:
          scenario.trackerFailures && !finalRound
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
            const version = target === linearTracker ? (linearVersions += 1) : undefined;
            attempt.version = version;
            if (before) report(target, recordId, before, after, push.push, version);
            else target.creates += 1;
            // As the adapters answer: a status AgencyOS does not map is null,
            // and Linear's answer carries the issue's version, the user a
            // name it was asked to assign matched, and the user it holds.
            answer = {
              ...after,
              id: recordId,
              ...(after.status === TRACKER_ONLY_STATUS[target.field] ? { status: null } : {}),
              ...(version === undefined ? {} : { updatedAt: linearVersion(version) }),
              ...(target === linearTracker
                ? {
                    assigneeId: after.assignee === null ? null : linearUserId(after.assignee),
                    ...(typeof sent.assignee === "string" ? { matchedAssigneeId: linearUserId(sent.assignee) } : {}),
                  }
                : {}),
            } as Fields & { id: string };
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
              attempt.unknown = outcome !== "ok" && error !== null && findIntegrationError(error)?.outcome === "unknown";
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
  const linearLogs = createLinearLogs();
  const mondayLogs = createMondayLogs();
  const toLinear = syncTaskToLinear({ tasks, syncLogs: linearLogs, getLinear: () => linear });
  const toMonday = syncTaskToMonday({ tasks, syncLogs: mondayLogs, getMonday: () => monday });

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
    for (const target of trackers) linkedTo.set(target.field, links[target.field] ?? null);
  }
  const current = async () => (await stored.getByTenantAndId(TENANT, created.id))!;

  let pushes = 0;
  const results: Array<Promise<unknown>> = [];
  const start = (field: TrackerLinkField, copy: Task) => {
    pushes += 1;
    const sync = field === "linearIssueId" ? toLinear : toMonday;
    const result = pushContext.run({ push: pushes, revision: 0, statusRevision: 0, status: "todo", assignee: null }, () =>
      sync(copy),
    );
    results.push(result.catch((error: unknown) => problems.push(`G6: push ${pushes} threw ${String(error)}`)));
    steps.push(`push ${pushes} to ${field}`);
  };

  let saves = 0;
  const save = async (patch?: TaskUpdateRecord) => {
    saves += 1;
    const change =
      patch ??
      (random() < 0.15
        ? {}
        : {
            status: pick(STATUSES),
            assignee: pick(ASSIGNEES),
            ...(random() < 0.6 ? { title: `T${saves}` } : {}),
          });
    const saved = (await tasks.updateByTenantAndId(TENANT, created.id, change))!;
    steps.push(`save ${saves} ${JSON.stringify(change)}`);
    // A push may be given a copy older than the Task its claim answers.
    const copy = patch === undefined && random() < 0.2 ? created : saved;
    start("linearIssueId", copy);
    start("mondayItemId", copy);
  };

  const changeInTracker = async (target: Tracker) => {
    const link = (await current())[target.field];
    const before = link ? target.records.get(link) : undefined;
    if (!link || !before) return;
    const trackerOnly = scenario.trackerOnly === true && random() < 0.5;
    const after = {
      ...before,
      status: trackerOnly ? TRACKER_ONLY_STATUS[target.field] : TRACKER_STATUS[target.field][pick(STATUSES)],
      assignee: pick(ASSIGNEES),
    };
    target.records.set(link, after);
    target.lastWrite = clock += 1;
    report(target, link, before, after, 0, target === linearTracker ? (linearVersions += 1) : undefined);
    steps.push(`changed in ${target.field}: ${JSON.stringify(after)}`);
  };

  // As the webhook routes do: the Task is read when the report arrives and
  // given to the inbound handler with the repository, and a Task the handler
  // changed goes on to the other tracker only. Its Linear lookup, Monday.com
  // item read (read when asked, answered later) and storage writes wait on
  // the schedule. A hold that is made is taken as the rule says: at the
  // status revision the Task had when the report arrived.
  let deliveries = 0;
  const delivered: Array<Promise<unknown>> = [];
  /** The Linear claim and version as stored now, for a write that counts a claim's age at `at`. */
  const linearState = (at: Date) => stored.getLinearReportState(TENANT, created.id, at);
  const newerThan = (reported: Date | null, seenAt: Date | null | undefined) =>
    reported === null || seenAt === null || seenAt === undefined || seenAt.getTime() < reported.getTime();
  /** A report is sent, unless it is sent again and the push it found under way still holds the claim. */
  const deliverable = (report: Report) => report.after === undefined || holders.get("linearIssueId") !== report.after;
  const deliver = async (target: Tracker, index: number) => {
    const sent = target.reports.splice(index, 1)[0]!;
    const { id, fields, values, by, version } = sent;
    const delivery = (deliveries += 1);
    const task = await current();
    if (task[target.field] !== id) {
      steps.push(`delivery ${delivery}: ${target.field} reports ${JSON.stringify(values)} for an unlinked record`);
      return;
    }
    const arrivedAt = statusRevision;
    const keptOnArrival = target.keptAt;
    const reported = version === undefined ? null : linearVersion(version);
    // Linear's report carries the state; Monday.com's handler reads the item.
    let trackerOnly =
      target === linearTracker && fields.includes("status") && values.status === TRACKER_ONLY_STATUS.linearIssueId;
    let asked = false;
    const wait = (label: string) => gated(`delivery ${delivery} ${label}`, async () => undefined, () => undefined, ["done"]);
    // The status version the delivery first read: a state AgencyOS has no
    // equivalent for that is older than it is left out, and held nowhere.
    let statusSeenAtFirst: Date | null | undefined;
    const inbound: TaskRepository = {
      ...tasks,
      getLinearReportState: async (tenantId, taskId, now) => {
        const state = await tasks.getLinearReportState(tenantId, taskId, now);
        if (statusSeenAtFirst === undefined) statusSeenAtFirst = state?.fieldSeenAt.status ?? null;
        return state;
      },
      holdTrackerStatus: (tenantId, taskId, field, record, seen, linearReport) => {
        asked = true;
        if (record !== id) problems.push(`G10: delivery ${delivery} held ${field} for ${record}, reported by ${id}`);
        let atHold: Awaited<ReturnType<typeof linearState>> = null;
        let liveNow = false;
        return gated(
          `delivery ${delivery} holds ${field} at ${JSON.stringify(seen)}`,
          async () => {
            // Linear's claim and version as stored when the hold lands.
            const byReport = linearState(linearReport?.now ?? new Date());
            const current = linearState(new Date());
            const made = stored.holdTrackerStatus(tenantId, taskId, field, record, seen, linearReport);
            atHold = await byReport;
            liveNow = (await current)?.pushLive ?? false;
            return made;
          },
          (made) => {
            steps.push(`delivery ${delivery} ${made ? "held" : "could not hold"} ${field}`);
            // G10: a push that finished since may have landed after the
            // tracker was read, and a push that replaced the record links
            // another, so only a hold with nothing moved is made. A Linear
            // hold also waits for a push under way, and needs a report newer
            // than the version AgencyOS stored.
            const statusSeenAt = atHold?.fieldSeenAt.status ?? null;
            const linearDue =
              field !== "linearIssueId" ||
              (atHold !== null &&
                !atHold.pushLive &&
                newerThan(reported, atHold.seenAt) &&
                (reported === null || statusSeenAt === null || statusSeenAt.getTime() <= reported.getTime()));
            const due =
              statusRevision === arrivedAt &&
              trackerOf(field).keptAt === keptOnArrival &&
              linkedTo.get(field) === id &&
              linearDue;
            if (made !== due) {
              problems.push(
                `G10: delivery ${delivery} ${made ? "held" : "did not hold"} ${field} for ${id} (linked ${String(linkedTo.get(field))}), with status revision ${statusRevision} (${arrivedAt} on arrival), kept ${String(trackerOf(field).keptAt)} (${String(keptOnArrival)} on arrival), and Linear ${JSON.stringify(atHold)} for version ${String(version)}`,
              );
            }
            if (made && field === "linearIssueId" && liveNow) {
              problems.push(`G12: delivery ${delivery} held a status while a push to Linear held a live claim`);
            }
            // A known gap: a report of a state AgencyOS has no equivalent for,
            // held back and sent again, can be held after a later write
            // replaced that state in Linear, one AgencyOS keeps no version of
            // (a change made in Linear, or a push whose answer was lost).
            if (made && field === "linearIssueId" && linearTracker.records.get(id)?.status !== values.status) {
              exempt.staleHold = true;
              steps.push(`delivery ${delivery} held ${values.status}, which Linear no longer holds`);
            }
            if (made) trackerOf(field).keptAt = arrivedAt;
          },
          ["done"],
        );
      },
      updateByTenantAndId: (tenantId, taskId, patch, linearReport) => {
        let liveNow = false;
        return gated(
          `delivery ${delivery} applies ${JSON.stringify(patch)}`,
          async () => {
            const current = linearState(new Date());
            const updated = tasks.updateByTenantAndId(tenantId, taskId, patch, linearReport);
            liveNow = (await current)?.pushLive ?? false;
            return updated;
          },
          (updated) => {
            if (updated === null) return;
            if (target === mondayTracker) {
              // A known gap: Monday.com gives AgencyOS no version of its items
              // (ticket 35), so a report whose item read saw the item as it
              // was before a later push wrote it can land after that push read
              // the Task. The Task and Monday.com differ until the next push
              // to Monday.com.
              const holding = mondayTracker.records.get(id);
              const applied = mapAgencyTaskToMonday(updated);
              for (const name of ["status", "assignee"] as const) {
                if (holding !== undefined && Object.hasOwn(patch, name) && holding[name] !== applied[name]) {
                  staleMondayFields.add(name);
                  steps.push(`delivery ${delivery} applied ${name} ${String(applied[name])}, which Monday.com no longer holds`);
                }
              }
              return;
            }
            const changes = (["status", "assignee"] as const).filter((name) => Object.hasOwn(patch, name));
            // A Linear report showing another user than the one Linear took makes the next push send the assignee.
            const taken = linearTracker.assigneeTaken;
            const takenUser = taken === undefined || taken === null ? taken : linearUserId(taken);
            if (linearReport?.assigneeId !== undefined && takenUser !== linearReport.assigneeId) {
              linearTracker.assigneeTaken = undefined;
            }
            // A report of the assignee taken with its version makes that version known.
            if (version !== undefined && (Object.hasOwn(patch, "assignee") || linearReport?.known?.includes("assignee"))) {
              linearTracker.assigneeKnownAt = Math.max(linearTracker.assigneeKnownAt ?? 0, version);
            }
            // A write that changes nothing only keeps the report's versions.
            if (changes.length === 0) return;
            // G12: no Linear report lands while a push to Linear is under way.
            if (liveNow) problems.push(`G12: delivery ${delivery} changed the Task while a push to Linear held a live claim`);
            // G11: an echo of a push never sets a field whose version of its write that push stored.
            for (const name of changes) {
              if (by > 0 && version !== undefined && storedVersions[name].has(version)) {
                problems.push(`G11: delivery ${delivery} applied push ${by}'s own write of the ${name}, version ${version}, which that push stored`);
              }
            }
            // A report held back during a push can land after a later write
            // replaced its value in Linear; the report or push of that write
            // brings the Task and Linear together again (G9).
            const holding = linearTracker.records.get(id);
            for (const name of fields) {
              if (holding !== undefined && Object.hasOwn(patch, name) && holding[name] !== values[name]) {
                steps.push(`delivery ${delivery} applied ${name} ${String(values[name])}, which Linear no longer holds`);
              }
            }
          },
          ["done"],
        );
      },
    };
    steps.push(`delivery ${delivery}: ${target.field} reports ${JSON.stringify(fields)} of ${JSON.stringify(values)}`);
    const fromLinear = () =>
      applyLinearIssueUpdate({
        event: linearIssueUpdateEventSchema.parse(
          issueUpdatePayload({
            issueId: id,
            state: Object.values(LINEAR_STATES).find((state) => state.type === values.status)!,
            assignee: Object.values(LINEAR_USERS).find((user) => user.email === values.assignee) ?? null,
            updatedFrom: {
              ...(fields.includes("status") ? { stateId: "the previous state" } : {}),
              ...(fields.includes("assignee") ? { assigneeId: null } : {}),
            },
            createdAt: new Date().toISOString(),
            ...(reported === null ? {} : { updatedAt: reported.toISOString() }),
          }),
        ),
        task,
        tasks: inbound,
        syncLogs: linearLogs,
        findUserId: async (name) => {
          const userId = linearUserId(name);
          await wait(`asks Linear who ${name} is`);
          return userId;
        },
      });
    const fromMonday = () => {
      const { event } = mondayItemEventSchema.parse(
        fields[0] === "status"
          ? statusChangeEvent({ itemId: id, label: MONDAY_LABELS[values.status], triggerUuid: `${delivery}` })
          : columnChangeEvent({ itemId: id, columnId: "text", columnType: "text", triggerUuid: `${delivery}` }),
      );
      return applyMondayWebhook({
        event,
        change: mondayFieldChange(event, BOARD)!,
        task,
        tasks: inbound,
        syncLogs: mondayLogs,
        readItem: async (itemId) => {
          const record = mondayTracker.records.get(itemId);
          if (fields[0] === "status" && record?.status === TRACKER_ONLY_STATUS.mondayItemId) trackerOnly = true;
          await wait(`reads item ${itemId}${record ? "" : ", which is gone"}`);
          if (record === undefined) throw gone(mondayTracker);
          const snapshot: MondayItemSnapshot = {
            id: itemId,
            title: record.title,
            description: record.description,
            status: record.status === TRACKER_ONLY_STATUS.mondayItemId ? null : (record.status as MondayItemStatus),
            statusLabel: MONDAY_LABELS[record.status]!,
            assignee: record.assignee,
          };
          return snapshot;
        },
      });
    };
    let result: Awaited<ReturnType<typeof fromLinear | typeof fromMonday>>;
    try {
      result = await (target === linearTracker ? fromLinear() : fromMonday());
    } catch (error) {
      if (!(error instanceof LinearPushUnderWayError)) throw error;
      // Linear sends it again later, behind what it sends meanwhile.
      if (scenario.outages && sent.resends === RESENDS) {
        exempt.lostReport = true;
        steps.push(`delivery ${delivery}: a push to Linear is under way, and the report is lost after ${RESENDS} resends`);
        return;
      }
      target.reports.push({ ...sent, resends: sent.resends + 1, after: holders.get("linearIssueId") });
      steps.push(`delivery ${delivery}: a push to Linear is under way; Linear sends the report again once it is done`);
      return;
    }
    steps.push(`delivery ${delivery}: ${result.outcome}, applied ${JSON.stringify(result.patch)}`);
    // G10: a status AgencyOS has no equivalent for asks for a hold, unless the
    // report is ignored first or its status is older than one AgencyOS knows.
    const statusKnownLater =
      reported !== null && statusSeenAtFirst != null && statusSeenAtFirst.getTime() > reported.getTime();
    if (trackerOnly && !asked && result.outcome !== "ignored" && !statusKnownLater) {
      problems.push(`G10: delivery ${delivery} reported ${values.status} and asked for no hold`);
    }
    if (Object.keys(result.patch).length > 0) start(target === linearTracker ? "mondayItemId" : "linearIssueId", await current());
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
  const run = async () => {
    for (let turn = 0; ; turn += 1) {
      if (turn === 5_000) {
        problems.push("G4: the pushes did not settle");
        return;
      }
      await settle();
      const ready = waiting.filter((step) => !stopped.has(step.push));
      const moves: Array<() => Promise<void> | void> = ready.map((step) => () => {
        waiting.splice(waiting.indexOf(step), 1);
        const outcome = pick(step.outcomes);
        steps.push(`${step.push ? `push ${step.push}` : "webhook"}: ${step.label} (${outcome})`);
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
        // A delivery waits on its gated steps, so it runs beside the schedule.
        const next = target.reports.findIndex(deliverable);
        if (next >= 0) {
          moves.push(() => {
            delivered.push(deliver(target, next).catch((error: unknown) => problems.push(`a delivery threw ${String(error)}`)));
          });
        }
        if (scenario.reports && changesLeft > 0 && random() < 0.3) {
          moves.push(async () => {
            changesLeft -= 1;
            await changeInTracker(target);
          });
        }
        if (scenario.deletions && !finalRound && random() < 0.03) moves.push(() => deleteRecord(target));
      }
      if (scenario.outages && !finalRound && ready.length > 0) {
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
      if (moves.length === 0) return;
      vi.setSystemTime(Date.now() + 100);
      await pick(moves)();
    }
  };

  await run();
  await settle();
  if (!exempt.stopped) {
    if (waiting.length > 0) problems.push(`G4: still waiting: ${waiting.map((step) => step.label).join(", ")}`);
    await Promise.all([...results, ...delivered]);
  }
  if (!scenario.outages && (exempt.stopped || exempt.expired || exempt.storage)) {
    problems.push("an outage happened in a scenario without outages");
  }
  // A push that outlived its claim can reach a tracker after the push that
  // took the claim over, and the pushes after that leave its status out.
  if (!exempt.expired) problems.push(...leftOut, ...misjudged);

  // A lost report leaves the Task without a change made in a tracker, like a stopped push.
  const exempted = exempt.stopped || exempt.expired || exempt.unknownCreate || exempt.storage || exempt.lostReport;
  const settled = await current();
  for (const target of trackers) {
    const expected =
      target.field === "linearIssueId" ? mapAgencyTaskToLinear(settled) : mapAgencyTaskToMonday(settled);
    if (!exempt.expired && !exempt.unknownCreate && !exempt.storage && target.creates > 1 + target.deletions) {
      problems.push(`G5: ${target.creates} records created in ${target.field}`);
    }
    if (exempted) continue;
    if (target.applied.some((applied, index) => index > 0 && applied < target.applied[index - 1]!)) {
      problems.push(`G2: an older copy reached ${target.field} after a newer one`);
    }
    const last = target.attempts.at(-1);
    if (last === undefined) {
      problems.push(`G3: nothing was sent to ${target.field}`);
      continue;
    }
    // With reports, a tracker's report can land after a later push, so only
    // the next push brings the tracker and the Task together (G9).
    if (scenario.reports) continue;
    const link = settled[target.field];
    const record = link ? target.records.get(link) : undefined;
    if (last.ok && target.lastDeletion < target.lastWrite && !sameFields(record, expected)) {
      problems.push(`G2: ${target.field} holds ${JSON.stringify(record)}, the Task maps to ${JSON.stringify(expected)}`);
    }
    const sent = {
      ...last.sent,
      status: last.sent.status ?? last.status,
      assignee: Object.hasOwn(last.sent, "assignee") ? last.sent.assignee : last.assignee,
    };
    if (!sameFields(sent, expected)) {
      problems.push(`G3: the last push to ${target.field} sent ${JSON.stringify(last.sent)}, the Task maps to ${JSON.stringify(expected)}`);
    }
  }
  // A stopped push never finishes, one that outlived its claim can land after
  // the push that took the claim over, a lost report never lands, and a stale
  // hold keeps a state Linear no longer holds (all known gaps).
  if (exempt.stopped || exempt.expired || exempt.lostReport || exempt.staleHold || problems.length > 0) {
    return { problems, steps };
  }

  // G9: once one more save of another field has reached both trackers with
  // nothing failing, every tracker holds the Task as mapped, except a status
  // AgencyOS has no equivalent for that the tracker holds at the Task's last
  // status revision by the rule, and the known gaps of stale reports. Every
  // push has returned by now, so a claim one of them could not drop belongs to
  // no push, and is let expire.
  finalRound = true;
  savesLeft = 0;
  changesLeft = 0;
  const judged = misjudged.length;
  vi.setSystemTime(Date.now() + TRACKER_LINK_CLAIM_TTL_MS);
  holders.clear();
  steps.push("a claim lifetime passes; one more save, with nothing failing");
  await save({ title: "T-final" });
  await run();
  await settle();
  if (waiting.length > 0) problems.push(`G4: still waiting: ${waiting.map((step) => step.label).join(", ")}`);
  await Promise.all([...results, ...delivered]);
  problems.push(...misjudged.slice(judged));
  // Reports sent before the last save can still be lost or held stale.
  if (exempt.lostReport || exempt.staleHold) return { problems, steps };
  const final = await current();
  for (const target of trackers) {
    const expected = target.field === "linearIssueId" ? mapAgencyTaskToLinear(final) : mapAgencyTaskToMonday(final);
    const link = final[target.field];
    const record = link ? target.records.get(link) : undefined;
    const held = record?.status === TRACKER_ONLY_STATUS[target.field] && target.keptAt === statusRevision;
    const due: Fields = held ? { ...expected, status: record.status } : expected;
    if (sameFields(record, due)) continue;
    // The known gap above: Monday.com differs only in fields its report set to
    // a value it no longer held, after the last push to it took the claim.
    const apart = (["title", "description", "status", "assignee"] as const).filter((name) => record?.[name] !== due[name]);
    if (target === mondayTracker && record !== undefined && apart.every((name) => staleMondayFields.has(name))) {
      steps.push(`G9: ${target.field} differs in ${apart.join(" and ")}, set on the Task by a stale report, until the next push`);
      continue;
    }
    problems.push(
      `G9: ${target.field} holds ${JSON.stringify(record)}, the Task maps to ${JSON.stringify(expected)} (status revision ${statusRevision}, kept ${String(target.keptAt)})`,
    );
  }
  return { problems, steps };
};

const SCENARIOS: Array<[string, Scenario]> = [
  ["saves of a linked Task", { linked: true, trackerFailures: false, deletions: false, reports: false, outages: false }],
  ["saves of a Task with no records yet", { linked: false, trackerFailures: false, deletions: false, reports: false, outages: false }],
  ["tracker failures and deleted records", { linked: false, trackerFailures: true, deletions: true, reports: false, outages: false }],
  ["changes made in the trackers, and the trackers' reports", { linked: true, trackerFailures: false, deletions: false, reports: true, outages: false }],
  ["tracker-only statuses set in the trackers, with tracker failures", { linked: true, trackerFailures: true, deletions: false, reports: true, trackerOnly: true, outages: false }],
  ["stopped pushes, expired claims and storage failures", { linked: false, trackerFailures: true, deletions: true, reports: false, outages: true }],
  ["tracker-only statuses through outages and deleted records", { linked: true, trackerFailures: true, deletions: true, reports: true, trackerOnly: true, outages: true }],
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
