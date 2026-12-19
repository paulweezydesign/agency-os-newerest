import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { Task } from "../schemas";
import {
  TRACKER_LINK_CLAIM_TTL_MS,
  type LinearAssigneeMatch,
  type LinearReport,
  type LinearSeenAt,
  type TaskRepository,
  type TaskStatusRevision,
  type TrackerLinkField,
} from "../task-repository";

// Registers the tracker push claim cases every TaskRepository has to pass.
// Call it inside a describe block. Every tenant id starts with
// `tenantPrefix`, so a durable repository's caller can remove the run's
// records afterwards.
export const registerTaskRepositoryContract = (
  createRepository: () => TaskRepository,
  { tenantPrefix, missingId }: { tenantPrefix: string; missingId: string },
) => {
  const newTask = async (
    tasks: TaskRepository,
    links: { mondayItemId?: string | null; linearIssueId?: string | null } = {},
  ) =>
    tasks.create({
      tenantId: `${tenantPrefix}${randomUUID()}`,
      projectId: "project-synthetic",
      title: "Draft homepage",
      description: "Agency scope",
      status: "todo",
      assignee: null,
      ...links,
    });
  // Linked to a record in each tracker, as a Task is when a tracker reports its status.
  const linkedTask = (tasks: TaskRepository) =>
    newTask(tasks, { mondayItemId: `item-${randomUUID()}`, linearIssueId: `issue-${randomUUID()}` });
  /** Holds a status reported by the record the Task is linked to in that tracker. */
  const hold = (
    tasks: TaskRepository,
    task: Task,
    field: TrackerLinkField,
    seen: TaskStatusRevision,
    linearReport?: Omit<LinearReport, "record" | "known">,
  ) => tasks.holdTrackerStatus(task.tenantId, task.id, field, task[field]!, seen, linearReport);
  const now = new Date("2026-12-10T12:00:00.000Z");
  const later = (ms: number) => new Date(now.getTime() + ms);
  // Versions of a Linear issue, as Linear's answers and webhooks carry them.
  const version = new Date("2026-12-10T11:00:00.500Z");
  const older = new Date(version.getTime() - 1);
  const newer = new Date(version.getTime() + 1);
  /** A push to Linear that Linear carried out, finished with the issue's version its answer carried. */
  const finishLinearPush = async (tasks: TaskRepository, task: Task, token: string, seenAt?: Date | LinearSeenAt) => {
    await tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", { token, now });
    const versions = seenAt instanceof Date ? { issue: seenAt } : seenAt;
    return tasks.finishTrackerPush(task.tenantId, task.id, "linearIssueId", token, undefined, undefined, versions);
  };
  const linearVersion = async (tasks: TaskRepository, task: Task) =>
    (await tasks.getLinearReportState(task.tenantId, task.id, now))?.seenAt;
  const fieldVersions = async (tasks: TaskRepository, task: Task) =>
    (await tasks.getLinearReportState(task.tenantId, task.id, now))?.fieldSeenAt;
  const NO_FIELD_VERSIONS = { status: null, assignee: null };

  it.each<TrackerLinkField>(["mondayItemId", "linearIssueId"])(
    "lets one of two pushes claim the %s push, and links it once",
    async (field) => {
      const tasks = createRepository();
      const task = await newTask(tasks);

      const [first, second] = await Promise.all([
        tasks.claimTrackerPush(task.tenantId, task.id, field, { token: "a", now }),
        tasks.claimTrackerPush(task.tenantId, task.id, field, { token: "b", now }),
      ]);

      expect([first, second].filter((claimed) => claimed !== null)).toHaveLength(1);
      const winner = first !== null ? "a" : "b";
      const loser = winner === "a" ? "b" : "a";
      expect(await tasks.completeTrackerLink(task.tenantId, task.id, field, loser, "999")).toBeNull();
      const linked = await tasks.completeTrackerLink(task.tenantId, task.id, field, winner, "123");
      expect(linked).toMatchObject({ id: task.id, [field]: "123" });
      expect(await tasks.getByTenantAndId(task.tenantId, task.id)).toMatchObject({ [field]: "123" });
    },
  );

  it("answers the Task as stored when claimed, linked or not, without an expected link", async () => {
    const tasks = createRepository();
    const linked = await newTask(tasks, { mondayItemId: "2000000001", linearIssueId: "lin-3" });
    const saved = await tasks.updateByTenantAndId(linked.tenantId, linked.id, { status: "done" });

    const monday = await tasks.claimTrackerPush(linked.tenantId, linked.id, "mondayItemId", {
      token: "a",
      now,
    });
    const linear = await tasks.claimTrackerPush(linked.tenantId, linked.id, "linearIssueId", {
      token: "b",
      now,
    });

    expect(monday?.task).toEqual(saved);
    expect(linear?.task).toEqual(saved);
  });

  it("refuses a second claim while the first is live, and keeps the two trackers' claims apart", async () => {
    const tasks = createRepository();
    const task = await newTask(tasks);
    await tasks.claimTrackerPush(task.tenantId, task.id, "mondayItemId", { token: "a", now });

    const second = await tasks.claimTrackerPush(task.tenantId, task.id, "mondayItemId", {
      token: "b",
      now: later(TRACKER_LINK_CLAIM_TTL_MS - 1),
    });
    const otherTracker = await tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", {
      token: "c",
      now,
    });

    expect(second).toBeNull();
    expect(otherTracker).not.toBeNull();
    expect(await tasks.markTrackerPushPending(task.tenantId, task.id, "mondayItemId", now)).toEqual(now);
    expect(await tasks.finishTrackerPush(task.tenantId, task.id, "linearIssueId", "c")).toMatchObject({
      pending: false,
    });
  });

  it("marks only a live claim, and answers when it was taken", async () => {
    const tasks = createRepository();
    const task = await newTask(tasks);

    const unclaimed = await tasks.markTrackerPushPending(task.tenantId, task.id, "linearIssueId", now);
    await tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", { token: "a", now });
    const live = await tasks.markTrackerPushPending(
      task.tenantId,
      task.id,
      "linearIssueId",
      later(TRACKER_LINK_CLAIM_TTL_MS - 1),
    );
    const expired = await tasks.markTrackerPushPending(
      task.tenantId,
      task.id,
      "linearIssueId",
      later(TRACKER_LINK_CLAIM_TTL_MS),
    );

    expect(unclaimed).toBeNull();
    expect(live).toEqual(now);
    expect(expired).toBeNull();
  });

  it("finishes a push: answers the Task as stored and its mark, and frees the claim unmarked", async () => {
    const tasks = createRepository();
    const task = await newTask(tasks);
    await tasks.claimTrackerPush(task.tenantId, task.id, "mondayItemId", { token: "a", now });
    const saved = await tasks.updateByTenantAndId(task.tenantId, task.id, {
      status: "done",
      assignee: "bob@agency.test",
    });
    await tasks.markTrackerPushPending(task.tenantId, task.id, "mondayItemId", now);

    const finished = await tasks.finishTrackerPush(task.tenantId, task.id, "mondayItemId", "a");
    const next = await tasks.claimTrackerPush(task.tenantId, task.id, "mondayItemId", {
      token: "b",
      now,
    });
    const nextFinished = await tasks.finishTrackerPush(task.tenantId, task.id, "mondayItemId", "b");

    expect(finished).toEqual({ task: saved, pending: true });
    expect(next?.task).toEqual(saved);
    expect(nextFinished).toEqual({ task: saved, pending: false });
  });

  it("answers null to a finish with another token, and leaves the claim held", async () => {
    const tasks = createRepository();
    const task = await newTask(tasks);
    await tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", { token: "a", now });

    const other = await tasks.finishTrackerPush(task.tenantId, task.id, "linearIssueId", "other");
    const blocked = await tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", {
      token: "b",
      now,
    });

    expect(other).toBeNull();
    expect(blocked).toBeNull();
    expect(await tasks.finishTrackerPush(task.tenantId, task.id, "linearIssueId", "a")).not.toBeNull();
    expect(await tasks.finishTrackerPush(task.tenantId, task.id, "linearIssueId", "a")).toBeNull();
  });

  it("lets a later push take over a claim older than the claim lifetime, unmarked, and refuses the old holder", async () => {
    const tasks = createRepository();
    const task = await newTask(tasks);
    await tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", { token: "a", now });
    await tasks.markTrackerPushPending(task.tenantId, task.id, "linearIssueId", now);

    const takeover = await tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", {
      token: "c",
      now: later(TRACKER_LINK_CLAIM_TTL_MS),
    });

    expect(takeover).not.toBeNull();
    expect(await tasks.finishTrackerPush(task.tenantId, task.id, "linearIssueId", "a")).toBeNull();
    expect(await tasks.completeTrackerLink(task.tenantId, task.id, "linearIssueId", "a", "x")).toBeNull();
    expect(await tasks.finishTrackerPush(task.tenantId, task.id, "linearIssueId", "c")).toMatchObject({
      pending: false,
    });
    expect((await tasks.getByTenantAndId(task.tenantId, task.id))?.linearIssueId).toBeNull();
  });

  it("lets the holder finish or link a claim older than the claim lifetime that no push took over", async () => {
    const tasks = createRepository();
    const task = await newTask(tasks);
    const stale = new Date(Date.now() - TRACKER_LINK_CLAIM_TTL_MS - 60_000);
    await tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", { token: "a", now: stale });
    await tasks.markTrackerPushPending(task.tenantId, task.id, "linearIssueId", stale);
    await tasks.claimTrackerPush(task.tenantId, task.id, "mondayItemId", { token: "b", now: stale });

    const finished = await tasks.finishTrackerPush(task.tenantId, task.id, "linearIssueId", "a");
    const linked = await tasks.completeTrackerLink(task.tenantId, task.id, "mondayItemId", "b", "123");

    expect(finished).toEqual({ task, pending: true });
    expect(linked).toMatchObject({ id: task.id, mondayItemId: "123" });
  });

  it("links with every save made while the claim was held, and drops the claim and its mark", async () => {
    const tasks = createRepository();
    const task = await newTask(tasks);
    await tasks.claimTrackerPush(task.tenantId, task.id, "mondayItemId", { token: "a", now });
    await tasks.updateByTenantAndId(task.tenantId, task.id, { status: "done", assignee: "bob@agency.test" });
    await tasks.markTrackerPushPending(task.tenantId, task.id, "mondayItemId", now);

    const linked = await tasks.completeTrackerLink(task.tenantId, task.id, "mondayItemId", "a", "123");
    const next = await tasks.claimTrackerPush(task.tenantId, task.id, "mondayItemId", {
      token: "b",
      now,
    });

    expect(linked).toMatchObject({ status: "done", assignee: "bob@agency.test", mondayItemId: "123" });
    expect(next?.task).toEqual(linked);
    expect(await tasks.finishTrackerPush(task.tenantId, task.id, "mondayItemId", "b")).toMatchObject({
      pending: false,
    });
  });

  it("neither shows a claim on the Task nor changes it when claiming, marking or finishing", async () => {
    const tasks = createRepository();
    const task = await newTask(tasks);

    const claimed = await tasks.claimTrackerPush(task.tenantId, task.id, "mondayItemId", {
      token: "a",
      now,
    });
    await tasks.markTrackerPushPending(task.tenantId, task.id, "mondayItemId", now);
    const finished = await tasks.finishTrackerPush(task.tenantId, task.id, "mondayItemId", "a");

    expect(claimed?.task).toEqual(task);
    expect(finished?.task).toEqual(task);
    expect(await tasks.getByTenantAndId(task.tenantId, task.id)).toEqual(task);
  });

  it("stores no Linear assignee match until a push to Linear saves one", async () => {
    const tasks = createRepository();
    const task = await newTask(tasks, { linearIssueId: "lin-3" });
    await tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", { token: "a", now });
    await tasks.finishTrackerPush(task.tenantId, task.id, "linearIssueId", "a");

    expect(await tasks.getLinearAssigneeMatch(task.tenantId, task.id)).toBeNull();
  });

  it("saves the Linear assignee match with the finish of a push, and replaces, keeps or forgets it with each later finish", async () => {
    const tasks = createRepository();
    const task = await newTask(tasks);
    const finishWith = async (token: string, match?: LinearAssigneeMatch | null) => {
      await tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", { token, now });
      await tasks.finishTrackerPush(task.tenantId, task.id, "linearIssueId", token, match);
      return tasks.getLinearAssigneeMatch(task.tenantId, task.id);
    };

    expect(await finishWith("a", { name: "jdoe", userId: "user-alice" })).toEqual({
      name: "jdoe",
      userId: "user-alice",
    });
    expect(await finishWith("b")).toEqual({ name: "jdoe", userId: "user-alice" });
    expect(await finishWith("c", { name: "carol@agency.test", userId: null })).toEqual({
      name: "carol@agency.test",
      userId: null,
    });
    expect(await finishWith("d", null)).toBeNull();
  });

  it("saves the Linear assignee match with the link of a push, or forgets it", async () => {
    const tasks = createRepository();
    const task = await newTask(tasks);
    await tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", { token: "a", now });
    const linked = await tasks.completeTrackerLink(task.tenantId, task.id, "linearIssueId", "a", "lin-1", {
      name: "jdoe",
      userId: "user-alice",
    });
    const saved = await tasks.getLinearAssigneeMatch(task.tenantId, task.id);
    await tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", { token: "b", now });
    await tasks.completeTrackerLink(task.tenantId, task.id, "linearIssueId", "b", "lin-2", null);

    expect(linked).toMatchObject({ linearIssueId: "lin-1" });
    expect(saved).toEqual({ name: "jdoe", userId: "user-alice" });
    expect(await tasks.getLinearAssigneeMatch(task.tenantId, task.id)).toBeNull();
  });

  it("saves no Linear assignee match for a push whose claim no longer holds", async () => {
    const tasks = createRepository();
    const task = await newTask(tasks);
    const match = { name: "jdoe", userId: "user-alice" };
    await tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", { token: "a", now });

    expect(await tasks.finishTrackerPush(task.tenantId, task.id, "linearIssueId", "other", match)).toBeNull();
    expect(await tasks.completeTrackerLink(task.tenantId, task.id, "linearIssueId", "other", "x", match)).toBeNull();
    expect(await tasks.getLinearAssigneeMatch(task.tenantId, task.id)).toBeNull();

    await tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", {
      token: "newer",
      now: later(TRACKER_LINK_CLAIM_TTL_MS),
    });
    await tasks.finishTrackerPush(task.tenantId, task.id, "linearIssueId", "newer", {
      name: "carol@agency.test",
      userId: null,
    });
    expect(await tasks.finishTrackerPush(task.tenantId, task.id, "linearIssueId", "a", match)).toBeNull();
    expect(await tasks.getLinearAssigneeMatch(task.tenantId, task.id)).toEqual({
      name: "carol@agency.test",
      userId: null,
    });
  });

  it("never shows the Linear assignee match on a Task, and keeps it through a push to Monday.com and a save", async () => {
    const tasks = createRepository();
    const issueId = `lin-${randomUUID()}`;
    const itemId = `item-${randomUUID()}`;
    const task = await newTask(tasks, { linearIssueId: issueId });
    const match = { name: "jdoe", userId: "user-alice" };
    await tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", { token: "a", now });
    const finished = await tasks.finishTrackerPush(task.tenantId, task.id, "linearIssueId", "a", match);
    const claimed = await tasks.claimTrackerPush(task.tenantId, task.id, "mondayItemId", { token: "b", now });
    const linked = await tasks.completeTrackerLink(task.tenantId, task.id, "mondayItemId", "b", itemId);
    await tasks.claimTrackerPush(task.tenantId, task.id, "mondayItemId", { token: "c", now });
    const mondayFinished = await tasks.finishTrackerPush(task.tenantId, task.id, "mondayItemId", "c");
    const updated = await tasks.updateByTenantAndId(task.tenantId, task.id, { status: "done" });
    const kept = await tasks.getLinearAssigneeMatch(task.tenantId, task.id);
    await tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", { token: "d", now });
    const relinked = await tasks.completeTrackerLink(task.tenantId, task.id, "linearIssueId", "d", issueId, match);

    expect(finished?.task).toEqual(task);
    expect(kept).toEqual(match);
    const seen = [
      finished?.task,
      claimed?.task,
      linked,
      mondayFinished?.task,
      updated,
      relinked,
      await tasks.getByTenantAndId(task.tenantId, task.id),
      await tasks.getByLinearIssueId(issueId),
      await tasks.getByMondayItemId(itemId),
      ...(await tasks.listByTenantAndProject(task.tenantId, task.projectId)),
    ];
    expect(seen).toHaveLength(10);
    for (const shown of seen) {
      expect(shown).not.toBeNull();
      expect(shown).not.toHaveProperty("linearAssignee");
    }
  });

  it("scopes the Linear assignee match to the Tenant and answers null for an unknown or malformed id", async () => {
    const tasks = createRepository();
    const task = await newTask(tasks);
    await tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", { token: "a", now });
    await tasks.finishTrackerPush(task.tenantId, task.id, "linearIssueId", "a", {
      name: "jdoe",
      userId: "user-alice",
    });

    expect(await tasks.getLinearAssigneeMatch("another-tenant", task.id)).toBeNull();
    expect(await tasks.getLinearAssigneeMatch(task.tenantId, missingId)).toBeNull();
    expect(await tasks.getLinearAssigneeMatch(task.tenantId, "not-an-id")).toBeNull();
    expect(await tasks.getLinearAssigneeMatch(task.tenantId, task.id)).toEqual({
      name: "jdoe",
      userId: "user-alice",
    });
  });

  it("answers a status revision with each claim that moves on only when a save changes the status", async () => {
    const tasks = createRepository();
    const task = await newTask(tasks);
    const claimOnce = async (token: string) => {
      const claimed = await tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", { token, now });
      await tasks.finishTrackerPush(task.tenantId, task.id, "linearIssueId", token);
      return claimed!.statusRevision;
    };
    const save = (patch: Parameters<TaskRepository["updateByTenantAndId"]>[2]) =>
      tasks.updateByTenantAndId(task.tenantId, task.id, patch);

    const first = await claimOnce("a");
    await save({ assignee: "bob@agency.test", title: "Ship homepage" });
    const afterAssignee = await claimOnce("b");
    await save({ status: "todo", assignee: null });
    const afterSameStatus = await claimOnce("c");
    await save({ status: "done" });
    const afterChange = await claimOnce("d");
    await save({ status: "todo" });
    const afterChangeBack = await claimOnce("e");

    expect(afterAssignee).toBe(first);
    expect(afterSameStatus).toBe(first);
    expect(afterChange).toBeGreaterThan(first);
    expect(afterChangeBack).toBeGreaterThan(afterChange);
  });

  it.each<TrackerLinkField>(["mondayItemId", "linearIssueId"])(
    "keeps the status revision a %s push sent, until the status changes, and apart from the other tracker",
    async (field) => {
      const tasks = createRepository();
      const task = await newTask(tasks);
      const other: TrackerLinkField = field === "mondayItemId" ? "linearIssueId" : "mondayItemId";
      const claim = async (token: string, on: TrackerLinkField = field) =>
        (await tasks.claimTrackerPush(task.tenantId, task.id, on, { token, now }))!;

      const fresh = await claim("a");
      await tasks.finishTrackerPush(task.tenantId, task.id, field, "a", undefined, fresh.statusRevision);
      const mirrored = await claim("b");
      await tasks.finishTrackerPush(task.tenantId, task.id, field, "b");
      const elsewhere = await claim("c", other);
      await tasks.finishTrackerPush(task.tenantId, task.id, other, "c");
      await tasks.updateByTenantAndId(task.tenantId, task.id, { assignee: "bob@agency.test" });
      const afterAssignee = await claim("d");
      await tasks.finishTrackerPush(task.tenantId, task.id, field, "d");
      await tasks.updateByTenantAndId(task.tenantId, task.id, { status: "done" });
      await tasks.updateByTenantAndId(task.tenantId, task.id, { status: "todo" });
      const changedBack = await claim("e");

      expect(fresh.statusMirrored).toBe(false);
      expect(mirrored).toMatchObject({ statusMirrored: true, statusRevision: fresh.statusRevision });
      expect(elsewhere.statusMirrored).toBe(false);
      expect(afterAssignee.statusMirrored).toBe(true);
      expect(changedBack).toMatchObject({ statusMirrored: false, task: { status: "todo" } });
    },
  );

  it("keeps the status revision a push sent with the link of a new record", async () => {
    const tasks = createRepository();
    const task = await newTask(tasks);
    const claimed = (await tasks.claimTrackerPush(task.tenantId, task.id, "mondayItemId", { token: "a", now }))!;
    await tasks.completeTrackerLink(task.tenantId, task.id, "mondayItemId", "a", "123", undefined, claimed.statusRevision);

    const next = await tasks.claimTrackerPush(task.tenantId, task.id, "mondayItemId", { token: "b", now });

    expect(next).toMatchObject({ statusMirrored: true, task: { mondayItemId: "123" } });
  });

  it("keeps no status revision for a push whose claim no longer holds", async () => {
    const tasks = createRepository();
    const task = await newTask(tasks);
    const old = (await tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", { token: "a", now }))!;

    expect(await tasks.finishTrackerPush(task.tenantId, task.id, "linearIssueId", "other", undefined, old.statusRevision)).toBeNull();
    expect(
      await tasks.completeTrackerLink(task.tenantId, task.id, "linearIssueId", "other", "x", undefined, old.statusRevision),
    ).toBeNull();
    const takeover = (await tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", {
      token: "newer",
      now: later(TRACKER_LINK_CLAIM_TTL_MS),
    }))!;
    expect(await tasks.finishTrackerPush(task.tenantId, task.id, "linearIssueId", "a", undefined, old.statusRevision)).toBeNull();
    await tasks.finishTrackerPush(task.tenantId, task.id, "linearIssueId", "newer");

    expect(takeover.statusMirrored).toBe(false);
    expect(
      (await tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", { token: "b", now }))?.statusMirrored,
    ).toBe(false);
  });

  it("leaves the status unmirrored when a save changed it while the push that kept its revision was in flight", async () => {
    const tasks = createRepository();
    const task = await newTask(tasks);
    const claimed = (await tasks.claimTrackerPush(task.tenantId, task.id, "mondayItemId", { token: "a", now }))!;
    // A save changes the status while the push is in flight; the push keeps what it sent.
    await tasks.updateByTenantAndId(task.tenantId, task.id, { status: "in_progress" });
    await tasks.finishTrackerPush(task.tenantId, task.id, "mondayItemId", "a", undefined, claimed.statusRevision);

    const next = await tasks.claimTrackerPush(task.tenantId, task.id, "mondayItemId", { token: "b", now });

    expect(next).toMatchObject({ statusMirrored: false, task: { status: "in_progress" } });
    expect(next!.statusRevision).toBeGreaterThan(claimed.statusRevision);
  });

  it.each<TrackerLinkField>(["mondayItemId", "linearIssueId"])(
    "keeps no status revision for %s in a save that applies a status it reported",
    async (field) => {
      const tasks = createRepository();
      const task = await newTask(tasks);
      const other: TrackerLinkField = field === "mondayItemId" ? "linearIssueId" : "mondayItemId";
      // Both trackers took the status the Task was created with.
      for (const [on, token] of [[field, "a"], [other, "b"]] as const) {
        const claimed = (await tasks.claimTrackerPush(task.tenantId, task.id, on, { token, now }))!;
        await tasks.finishTrackerPush(task.tenantId, task.id, on, token, undefined, claimed.statusRevision);
      }

      // The tracker's report may be older than what it holds, so it keeps nothing.
      await tasks.updateByTenantAndId(task.tenantId, task.id, { status: "in_progress" });
      const reporter = (await tasks.claimTrackerPush(task.tenantId, task.id, field, { token: "c", now }))!;
      const elsewhere = (await tasks.claimTrackerPush(task.tenantId, task.id, other, { token: "d", now }))!;

      expect(reporter).toMatchObject({ statusMirrored: false, task: { status: "in_progress" } });
      expect(elsewhere).toMatchObject({ statusMirrored: false, statusRevision: reporter.statusRevision });
    },
  );

  it("reads the Task's status with a status revision that moves on only when the status changes", async () => {
    const tasks = createRepository();
    const task = await newTask(tasks);
    const read = () => tasks.getStatusRevision(task.tenantId, task.id, "mondayItemId");

    const fresh = await read();
    await tasks.updateByTenantAndId(task.tenantId, task.id, { status: "todo", assignee: "bob@agency.test" });
    const sameStatus = await read();
    await tasks.updateByTenantAndId(task.tenantId, task.id, { status: "done" });
    const changed = await read();
    await tasks.updateByTenantAndId(task.tenantId, task.id, { status: "todo" });
    const changedBack = await read();
    const claimed = (await tasks.claimTrackerPush(task.tenantId, task.id, "mondayItemId", { token: "a", now }))!;

    expect(fresh).toEqual({ status: "todo", statusRevision: 0, keptRevision: null });
    expect(sameStatus).toEqual(fresh);
    expect(changed).toEqual({ status: "done", statusRevision: 1, keptRevision: null });
    expect(changedBack).toEqual({ status: "todo", statusRevision: 2, keptRevision: null });
    expect(claimed.statusRevision).toBe(changedBack!.statusRevision);
  });

  it.each<TrackerLinkField>(["mondayItemId", "linearIssueId"])(
    "holds a status for %s at the revision read, so its next push leaves the status out, and not the other tracker's",
    async (field) => {
      const tasks = createRepository();
      const task = await linkedTask(tasks);
      const other: TrackerLinkField = field === "mondayItemId" ? "linearIssueId" : "mondayItemId";
      // The tracker reported a mapped status, which kept nothing, then one AgencyOS has no equivalent for.
      const reported = (await tasks.updateByTenantAndId(task.tenantId, task.id, { status: "in_progress" }))!;
      const seen = (await tasks.getStatusRevision(task.tenantId, task.id, field))!;

      const held = await hold(tasks, task, field, seen);
      const after = await tasks.getByTenantAndId(task.tenantId, task.id);
      const holder = (await tasks.claimTrackerPush(task.tenantId, task.id, field, { token: "a", now }))!;
      const elsewhere = (await tasks.claimTrackerPush(task.tenantId, task.id, other, { token: "b", now }))!;

      expect(held).toBe(true);
      // A hold changes no Task field and no updatedAt.
      expect(after).toEqual(reported);
      expect(holder).toMatchObject({ statusMirrored: true, statusRevision: seen.statusRevision, task: reported });
      expect(elsewhere).toMatchObject({ statusMirrored: false, statusRevision: seen.statusRevision });
    },
  );

  it("holds the status of a Task stored without a status revision at revision 0", async () => {
    const tasks = createRepository();
    const task = await linkedTask(tasks);

    const held = await hold(tasks, task, "linearIssueId", {
      status: "todo",
      statusRevision: 0,
      keptRevision: null,
    });
    const claimed = (await tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", { token: "a", now }))!;

    expect(held).toBe(true);
    expect(claimed).toMatchObject({ statusMirrored: true, statusRevision: 0 });
    expect(await tasks.getByTenantAndId(task.tenantId, task.id)).toEqual(task);
  });

  it("refuses a hold once the status changed since it was read, even to and back, and keeps nothing", async () => {
    const tasks = createRepository();
    const task = await linkedTask(tasks);
    const pushed = (await tasks.claimTrackerPush(task.tenantId, task.id, "mondayItemId", { token: "a", now }))!;
    await tasks.finishTrackerPush(task.tenantId, task.id, "mondayItemId", "a", undefined, pushed.statusRevision);
    const seen = (await tasks.getStatusRevision(task.tenantId, task.id, "mondayItemId"))!;
    const holdSeen = () => hold(tasks, task, "mondayItemId", seen);

    await tasks.updateByTenantAndId(task.tenantId, task.id, { status: "done" });
    const changed = await holdSeen();
    await tasks.updateByTenantAndId(task.tenantId, task.id, { status: "todo" });
    const changedBack = await holdSeen();
    const wrongStatus = await hold(tasks, task, "mondayItemId", {
      status: "done",
      statusRevision: 2,
      keptRevision: 0,
    });
    const claimed = (await tasks.claimTrackerPush(task.tenantId, task.id, "mondayItemId", { token: "b", now }))!;

    expect([changed, changedBack, wrongStatus]).toEqual([false, false, false]);
    expect(claimed).toMatchObject({ statusMirrored: false, statusRevision: 2, task: { status: "todo" } });
  });

  it("holds through a save of another field made after the status was read", async () => {
    const tasks = createRepository();
    const task = await linkedTask(tasks);
    const seen = (await tasks.getStatusRevision(task.tenantId, task.id, "mondayItemId"))!;
    const saved = await tasks.updateByTenantAndId(task.tenantId, task.id, { assignee: "bob@agency.test", title: "Ship" });

    expect(await hold(tasks, task, "mondayItemId", seen)).toBe(true);
    expect(await tasks.getByTenantAndId(task.tenantId, task.id)).toEqual(saved);
    expect(
      await tasks.claimTrackerPush(task.tenantId, task.id, "mondayItemId", { token: "a", now }),
    ).toMatchObject({ statusMirrored: true, task: { assignee: "bob@agency.test" } });
  });

  it("holds the current revision after several changes, so no older kept revision matches it", async () => {
    const tasks = createRepository();
    const task = await linkedTask(tasks);
    // Monday.com took the status after one change; AgencyOS has changed it since.
    await tasks.updateByTenantAndId(task.tenantId, task.id, { status: "in_progress" });
    const pushed = (await tasks.claimTrackerPush(task.tenantId, task.id, "mondayItemId", { token: "a", now }))!;
    await tasks.finishTrackerPush(task.tenantId, task.id, "mondayItemId", "a", undefined, pushed.statusRevision);
    await tasks.updateByTenantAndId(task.tenantId, task.id, { status: "done" });
    await tasks.updateByTenantAndId(task.tenantId, task.id, { status: "todo" });

    const seen = (await tasks.getStatusRevision(task.tenantId, task.id, "linearIssueId"))!;
    await hold(tasks, task, "linearIssueId", seen);
    const holder = (await tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", { token: "b", now }))!;
    const elsewhere = (await tasks.claimTrackerPush(task.tenantId, task.id, "mondayItemId", { token: "c", now }))!;

    expect(seen.statusRevision).toBeGreaterThan(pushed.statusRevision + 1);
    expect(holder).toMatchObject({ statusMirrored: true, statusRevision: seen.statusRevision });
    expect(elsewhere).toMatchObject({ statusMirrored: false, statusRevision: seen.statusRevision });
  });

  it("keeps the revision of a push that sent an older status and finished after the hold, so the next push sends the status", async () => {
    const tasks = createRepository();
    const task = await linkedTask(tasks);
    const inFlight = (await tasks.claimTrackerPush(task.tenantId, task.id, "mondayItemId", { token: "a", now }))!;
    await tasks.updateByTenantAndId(task.tenantId, task.id, { status: "in_progress" });
    const seen = (await tasks.getStatusRevision(task.tenantId, task.id, "mondayItemId"))!;
    const held = await hold(tasks, task, "mondayItemId", seen);
    await tasks.finishTrackerPush(task.tenantId, task.id, "mondayItemId", "a", undefined, inFlight.statusRevision);

    const next = (await tasks.claimTrackerPush(task.tenantId, task.id, "mondayItemId", { token: "b", now }))!;

    expect(held).toBe(true);
    expect(next).toMatchObject({ statusMirrored: false, statusRevision: seen.statusRevision });
    expect(next.statusRevision).toBeGreaterThan(inFlight.statusRevision);
  });

  it.each<TrackerLinkField>(["mondayItemId", "linearIssueId"])(
    "reads the revision kept for %s alone, and refuses a hold once a push to it kept another since",
    async (field) => {
      const tasks = createRepository();
      const task = await linkedTask(tasks);
      const other: TrackerLinkField = field === "mondayItemId" ? "linearIssueId" : "mondayItemId";
      // A push that sent the status the Task was created with is under way when AgencyOS changes it.
      const older = (await tasks.claimTrackerPush(task.tenantId, task.id, field, { token: "a", now }))!;
      await tasks.updateByTenantAndId(task.tenantId, task.id, { status: "in_progress" });
      const seen = (await tasks.getStatusRevision(task.tenantId, task.id, field))!;
      // It lands after the tracker was read and finishes before the hold.
      await tasks.finishTrackerPush(task.tenantId, task.id, field, "a", undefined, older.statusRevision);

      const held = await hold(tasks, task, field, seen);
      const next = (await tasks.claimTrackerPush(task.tenantId, task.id, field, { token: "b", now }))!;
      await tasks.finishTrackerPush(task.tenantId, task.id, field, "b", undefined, next.statusRevision);
      const kept = await tasks.getStatusRevision(task.tenantId, task.id, field);
      const elsewhere = await tasks.getStatusRevision(task.tenantId, task.id, other);

      expect(seen).toEqual({ status: "in_progress", statusRevision: 1, keptRevision: null });
      expect(held).toBe(false);
      expect(next).toMatchObject({ statusMirrored: false, statusRevision: 1 });
      expect(kept).toEqual({ status: "in_progress", statusRevision: 1, keptRevision: 1 });
      expect(elsewhere).toEqual({ status: "in_progress", statusRevision: 1, keptRevision: null });
    },
  );

  it("holds through a push to the other tracker that kept a revision after the status was read", async () => {
    const tasks = createRepository();
    const task = await linkedTask(tasks);
    const seen = (await tasks.getStatusRevision(task.tenantId, task.id, "mondayItemId"))!;
    const elsewhere = (await tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", { token: "a", now }))!;
    await tasks.finishTrackerPush(task.tenantId, task.id, "linearIssueId", "a", undefined, elsewhere.statusRevision);

    expect(await hold(tasks, task, "mondayItemId", seen)).toBe(true);
    expect(await tasks.getStatusRevision(task.tenantId, task.id, "mondayItemId")).toEqual({
      status: "todo",
      statusRevision: 0,
      keptRevision: 0,
    });
  });

  it("keeps nothing when a save changes the status while a hold races it", async () => {
    const tasks = createRepository();
    const task = await linkedTask(tasks);
    const seen = (await tasks.getStatusRevision(task.tenantId, task.id, "mondayItemId"))!;

    const [held] = await Promise.all([
      hold(tasks, task, "mondayItemId", seen),
      tasks.updateByTenantAndId(task.tenantId, task.id, { status: "done" }),
    ]);
    const claimed = (await tasks.claimTrackerPush(task.tenantId, task.id, "mondayItemId", { token: "a", now }))!;

    // Whichever lands first, the push after both sends the new status.
    expect(typeof held).toBe("boolean");
    expect(claimed).toMatchObject({ statusMirrored: false, statusRevision: 1, task: { status: "done" } });
  });

  it.each<TrackerLinkField>(["mondayItemId", "linearIssueId"])(
    "refuses a hold for a %s record the Task is no longer or never was linked to, though the new link kept the same revision",
    async (field) => {
      const tasks = createRepository();
      const task = await linkedTask(tasks);
      const unlinked = await newTask(tasks);
      const deleted = task[field]!;
      // The record took the status; a push that left the status out then found
      // it deleted and is creating another, while AgencyOS changes the status.
      const pushed = (await tasks.claimTrackerPush(task.tenantId, task.id, field, { token: "a", now }))!;
      await tasks.finishTrackerPush(task.tenantId, task.id, field, "a", undefined, pushed.statusRevision);
      const replacing = (await tasks.claimTrackerPush(task.tenantId, task.id, field, { token: "b", now }))!;
      await tasks.updateByTenantAndId(task.tenantId, task.id, { status: "done" });
      const seen = (await tasks.getStatusRevision(task.tenantId, task.id, field))!;
      await tasks.completeTrackerLink(task.tenantId, task.id, field, "b", "replacement", undefined, replacing.statusRevision);
      const afterLink = (await tasks.getStatusRevision(task.tenantId, task.id, field))!;

      const readBefore = await tasks.holdTrackerStatus(task.tenantId, task.id, field, deleted, seen);
      const readAfter = await tasks.holdTrackerStatus(task.tenantId, task.id, field, deleted, afterLink);
      const never = await tasks.holdTrackerStatus(
        unlinked.tenantId,
        unlinked.id,
        field,
        deleted,
        (await tasks.getStatusRevision(unlinked.tenantId, unlinked.id, field))!,
      );
      const next = (await tasks.claimTrackerPush(task.tenantId, task.id, field, { token: "c", now }))!;

      expect(afterLink).toEqual(seen);
      expect([readBefore, readAfter, never]).toEqual([false, false, false]);
      expect(next).toMatchObject({ statusMirrored: false, statusRevision: 1, task: { status: "done", [field]: "replacement" } });
      expect(
        (await tasks.claimTrackerPush(unlinked.tenantId, unlinked.id, field, { token: "d", now }))?.statusMirrored,
      ).toBe(false);
    },
  );

  it("refuses a hold or a read for another Tenant or an unknown or malformed id, and keeps no revision", async () => {
    const tasks = createRepository();
    const task = await linkedTask(tasks);
    const seen = (await tasks.getStatusRevision(task.tenantId, task.id, "linearIssueId"))!;

    expect(await tasks.getStatusRevision("another-tenant", task.id, "linearIssueId")).toBeNull();
    expect(await tasks.getStatusRevision(task.tenantId, missingId, "linearIssueId")).toBeNull();
    expect(await tasks.getStatusRevision(task.tenantId, "not-an-id", "linearIssueId")).toBeNull();
    const issueId = task.linearIssueId!;
    expect(await tasks.holdTrackerStatus("another-tenant", task.id, "linearIssueId", issueId, seen)).toBe(false);
    expect(await tasks.holdTrackerStatus(task.tenantId, missingId, "linearIssueId", issueId, seen)).toBe(false);
    expect(await tasks.holdTrackerStatus(task.tenantId, "not-an-id", "linearIssueId", issueId, seen)).toBe(false);

    expect(await tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", { token: "a", now })).toMatchObject({
      statusMirrored: false,
      statusRevision: 0,
      task: { status: "todo" },
    });
  });

  it("never shows a status revision on a Task", async () => {
    const tasks = createRepository();
    const task = await newTask(tasks);
    const claimed = await tasks.claimTrackerPush(task.tenantId, task.id, "mondayItemId", { token: "a", now });
    const finished = await tasks.finishTrackerPush(task.tenantId, task.id, "mondayItemId", "a", undefined, 0);
    const updated = await tasks.updateByTenantAndId(task.tenantId, task.id, { status: "done" });
    await tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", { token: "b", now });
    const linked = await tasks.completeTrackerLink(task.tenantId, task.id, "linearIssueId", "b", "lin-1", null, 1);

    const seen = [
      claimed?.task,
      finished?.task,
      updated,
      linked,
      await tasks.getByTenantAndId(task.tenantId, task.id),
      ...(await tasks.listByTenantAndProject(task.tenantId, task.projectId)),
    ];
    expect(seen).toHaveLength(6);
    for (const shown of seen) {
      expect(shown).not.toBeNull();
      expect(Object.keys(shown!).filter((key) => /revision/i.test(key))).toEqual([]);
    }
  });

  it("answers null to a save of the status for another Tenant or an unknown or malformed id, and moves no revision", async () => {
    const tasks = createRepository();
    const task = await newTask(tasks);
    const before = (await tasks.claimTrackerPush(task.tenantId, task.id, "mondayItemId", { token: "a", now }))!;
    await tasks.finishTrackerPush(task.tenantId, task.id, "mondayItemId", "a", undefined, before.statusRevision);

    expect(await tasks.updateByTenantAndId("another-tenant", task.id, { status: "done" })).toBeNull();
    expect(await tasks.updateByTenantAndId(task.tenantId, missingId, { status: "done" })).toBeNull();
    expect(await tasks.updateByTenantAndId(task.tenantId, "not-an-id", { status: "done" })).toBeNull();

    expect(await tasks.claimTrackerPush(task.tenantId, task.id, "mondayItemId", { token: "b", now })).toMatchObject({
      statusMirrored: true,
      statusRevision: before.statusRevision,
      task: { status: "todo" },
    });
  });

  it("scopes claims to the Tenant and answers null for an unknown or malformed id", async () => {
    const tasks = createRepository();
    const task = await newTask(tasks);
    const claim = { token: "a", now };

    expect(await tasks.claimTrackerPush("another-tenant", task.id, "mondayItemId", claim)).toBeNull();
    expect(await tasks.claimTrackerPush(task.tenantId, missingId, "mondayItemId", claim)).toBeNull();
    expect(await tasks.claimTrackerPush(task.tenantId, "not-an-id", "mondayItemId", claim)).toBeNull();
    expect(await tasks.markTrackerPushPending(task.tenantId, "not-an-id", "mondayItemId", now)).toBeNull();
    expect(await tasks.finishTrackerPush(task.tenantId, "not-an-id", "mondayItemId", "a")).toBeNull();
    expect(await tasks.completeTrackerLink(task.tenantId, "not-an-id", "mondayItemId", "a", "1")).toBeNull();

    await tasks.claimTrackerPush(task.tenantId, task.id, "mondayItemId", claim);
    expect(await tasks.markTrackerPushPending("another-tenant", task.id, "mondayItemId", now)).toBeNull();
    expect(await tasks.markTrackerPushPending(task.tenantId, missingId, "mondayItemId", now)).toBeNull();
    expect(await tasks.finishTrackerPush("another-tenant", task.id, "mondayItemId", "a")).toBeNull();
    expect(await tasks.completeTrackerLink("another-tenant", task.id, "mondayItemId", "a", "1")).toBeNull();
    expect((await tasks.getByTenantAndId(task.tenantId, task.id))?.mondayItemId).toBeNull();
    expect(await tasks.finishTrackerPush(task.tenantId, task.id, "mondayItemId", "a")).toEqual({
      task,
      pending: false,
    });
  });

  it("stores no Linear version until a push saves one, and says whether a push to Linear is under way", async () => {
    const tasks = createRepository();
    const task = await linkedTask(tasks);
    const state = (at: Date) => tasks.getLinearReportState(task.tenantId, task.id, at);

    const fresh = await state(now);
    await tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", { token: "a", now });
    const claimed = await state(now);
    const almostLapsed = await state(later(TRACKER_LINK_CLAIM_TTL_MS - 1));
    const lapsed = await state(later(TRACKER_LINK_CLAIM_TTL_MS));
    await tasks.finishTrackerPush(task.tenantId, task.id, "linearIssueId", "a");
    const finished = await state(now);

    expect(fresh).toEqual({ record: task.linearIssueId, pushLive: false, seenAt: null, fieldSeenAt: NO_FIELD_VERSIONS, assigneeUnmatched: false });
    expect(claimed).toEqual({ record: task.linearIssueId, pushLive: true, seenAt: null, fieldSeenAt: NO_FIELD_VERSIONS, assigneeUnmatched: false });
    expect(almostLapsed).toMatchObject({ pushLive: true });
    expect(lapsed).toMatchObject({ pushLive: false });
    expect(finished).toEqual({ record: task.linearIssueId, pushLive: false, seenAt: null, fieldSeenAt: NO_FIELD_VERSIONS, assigneeUnmatched: false });
  });

  it("saves Linear's version with the finish of a push, only forward, and keeps it through a finish without one", async () => {
    const tasks = createRepository();
    const task = await linkedTask(tasks);

    await finishLinearPush(tasks, task, "a", version);
    const first = await linearVersion(tasks, task);
    await finishLinearPush(tasks, task, "b", older);
    const afterOlder = await linearVersion(tasks, task);
    await finishLinearPush(tasks, task, "c");
    const afterNone = await linearVersion(tasks, task);
    await finishLinearPush(tasks, task, "d", newer);

    expect(first).toEqual(version);
    expect(afterOlder).toEqual(version);
    expect(afterNone).toEqual(version);
    expect(await linearVersion(tasks, task)).toEqual(newer);
  });

  it("replaces Linear's version with the link of a new issue, and forgets it when the link brings none", async () => {
    const tasks = createRepository();
    const task = await linkedTask(tasks);
    await finishLinearPush(tasks, task, "a", newer);

    const [replacement, another] = [`issue-${randomUUID()}`, `issue-${randomUUID()}`];

    await tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", { token: "b", now });
    const linked = await tasks.completeTrackerLink(task.tenantId, task.id, "linearIssueId", "b", replacement, undefined, undefined, { issue: older });
    const replaced = await linearVersion(tasks, task);
    await tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", { token: "c", now });
    await tasks.completeTrackerLink(task.tenantId, task.id, "linearIssueId", "c", another);

    // A version belongs to the issue it was read from, so an older one of the new issue replaces it.
    expect(linked).toMatchObject({ linearIssueId: replacement });
    expect(replaced).toEqual(older);
    expect(await tasks.getLinearReportState(task.tenantId, task.id, now)).toEqual({
      record: another,
      pushLive: false,
      seenAt: null,
      fieldSeenAt: NO_FIELD_VERSIONS,
      assigneeUnmatched: false,
    });
  });

  it("saves no Linear version for a push whose claim no longer holds", async () => {
    const tasks = createRepository();
    const task = await linkedTask(tasks);
    await tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", { token: "a", now });

    const otherFinish = await tasks.finishTrackerPush(task.tenantId, task.id, "linearIssueId", "other", undefined, undefined, { issue: newer });
    const otherLink = await tasks.completeTrackerLink(task.tenantId, task.id, "linearIssueId", "other", "x", undefined, undefined, { issue: newer });
    const unsaved = await linearVersion(tasks, task);
    await tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", {
      token: "takeover",
      now: later(TRACKER_LINK_CLAIM_TTL_MS),
    });
    await tasks.finishTrackerPush(task.tenantId, task.id, "linearIssueId", "takeover", undefined, undefined, { issue: older });
    const staleFinish = await tasks.finishTrackerPush(task.tenantId, task.id, "linearIssueId", "a", undefined, undefined, { issue: newer });
    const staleLink = await tasks.completeTrackerLink(task.tenantId, task.id, "linearIssueId", "a", "y", undefined, undefined, { issue: newer });

    expect([otherFinish, otherLink, unsaved, staleFinish, staleLink]).toEqual([null, null, null, null, null]);
    expect(await tasks.getLinearReportState(task.tenantId, task.id, now)).toEqual({
      record: task.linearIssueId,
      pushLive: false,
      seenAt: older,
      fieldSeenAt: NO_FIELD_VERSIONS,
      assigneeUnmatched: false,
    });
  });

  it("leaves Linear's version alone for a push or link to Monday.com, and counts only a claim of Linear as a push to Linear", async () => {
    const tasks = createRepository();
    const task = await newTask(tasks, { linearIssueId: `issue-${randomUUID()}` });
    await finishLinearPush(tasks, task, "a", version);

    await tasks.claimTrackerPush(task.tenantId, task.id, "mondayItemId", { token: "m1", now });
    const mondayClaimed = await tasks.getLinearReportState(task.tenantId, task.id, now);
    await tasks.completeTrackerLink(task.tenantId, task.id, "mondayItemId", "m1", "2000000001");
    const afterMondayLink = await linearVersion(tasks, task);
    const every = { issue: newer, status: newer, assignee: newer };
    await tasks.claimTrackerPush(task.tenantId, task.id, "mondayItemId", { token: "m2", now });
    await tasks.finishTrackerPush(task.tenantId, task.id, "mondayItemId", "m2", undefined, undefined, every);
    await tasks.claimTrackerPush(task.tenantId, task.id, "mondayItemId", { token: "m3", now });
    await tasks.completeTrackerLink(task.tenantId, task.id, "mondayItemId", "m3", "2000000002", undefined, undefined, every);

    expect(mondayClaimed).toEqual({ record: task.linearIssueId, pushLive: false, seenAt: version, fieldSeenAt: NO_FIELD_VERSIONS, assigneeUnmatched: false });
    expect(afterMondayLink).toEqual(version);
    expect(await linearVersion(tasks, task)).toEqual(version);
    expect(await fieldVersions(tasks, task)).toEqual(NO_FIELD_VERSIONS);
  });

  it("writes a Linear report only while the Task is linked to its issue, no push to Linear holds a live claim, and its version is newer than the one stored", async () => {
    const tasks = createRepository();
    const task = await linkedTask(tasks);
    const issue = task.linearIssueId!;
    const unversioned = await linkedTask(tasks);
    await finishLinearPush(tasks, task, "a", version);
    const stored = (await tasks.getByTenantAndId(task.tenantId, task.id))!;
    const report = (reported: Date | null, record = issue): LinearReport => ({
      record,
      version: reported,
      waitsForPush: true,
      now,
    });
    const write = (patch: Parameters<TaskRepository["updateByTenantAndId"]>[2], linearReport: LinearReport) =>
      tasks.updateByTenantAndId(task.tenantId, task.id, patch, linearReport);

    // Not newer, or of another issue: refused, through a status write and a plain one.
    const refused = [
      await write({ status: "done" }, report(version)),
      await write({ assignee: "bob@agency.test" }, report(version)),
      await write({ status: "done" }, report(older)),
      await write({ assignee: "bob@agency.test" }, report(older)),
      await write({ status: "done" }, report(newer, `issue-${randomUUID()}`)),
      await write({ assignee: "bob@agency.test" }, report(null, `issue-${randomUUID()}`)),
    ];
    // While a push holds a live claim: refused, even newer or without a version.
    await tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", { token: "b", now });
    refused.push(
      await write({ status: "done" }, report(newer)),
      await write({ assignee: "bob@agency.test" }, report(null)),
    );
    const afterRefused = await tasks.getByTenantAndId(task.tenantId, task.id);
    await tasks.finishTrackerPush(task.tenantId, task.id, "linearIssueId", "b");
    const revisionAfterRefused = await tasks.getStatusRevision(task.tenantId, task.id, "linearIssueId");

    const status = await write({ status: "done" }, report(newer));
    const assignee = await write({ assignee: "bob@agency.test" }, report(null));
    const first = await tasks.updateByTenantAndId(unversioned.tenantId, unversioned.id, { status: "done" }, {
      record: unversioned.linearIssueId!,
      version: older,
      waitsForPush: true,
      now,
    });

    expect(refused).toEqual([null, null, null, null, null, null, null, null]);
    // A refused write changes no field, no updatedAt and no revision.
    expect(afterRefused).toEqual(stored);
    expect(revisionAfterRefused).toEqual({ status: "todo", statusRevision: 0, keptRevision: null });
    expect(status).toMatchObject({ status: "done" });
    expect(assignee).toMatchObject({ status: "done", assignee: "bob@agency.test" });
    expect(await tasks.getStatusRevision(task.tenantId, task.id, "linearIssueId")).toMatchObject({ statusRevision: 1 });
    expect(first).toMatchObject({ status: "done" });
    // A report never moves the version: only a push does.
    expect(await linearVersion(tasks, task)).toEqual(version);
    expect(await linearVersion(tasks, unversioned)).toBeNull();
  });

  it("writes a Linear report once the push's claim is older than the claim lifetime", async () => {
    const tasks = createRepository();
    const task = await linkedTask(tasks);
    await tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", { token: "stopped", now });
    const at = (ms: number): LinearReport => ({
      record: task.linearIssueId!,
      version: newer,
      waitsForPush: true,
      now: later(ms),
    });

    const live = await tasks.updateByTenantAndId(task.tenantId, task.id, { status: "done" }, at(TRACKER_LINK_CLAIM_TTL_MS - 1));
    const lapsed = await tasks.updateByTenantAndId(task.tenantId, task.id, { status: "done" }, at(TRACKER_LINK_CLAIM_TTL_MS));

    expect(live).toBeNull();
    expect(lapsed).toMatchObject({ status: "done" });
  });

  it("refuses a hold whose Linear report is not newer than the stored version, or while a push to Linear holds a live claim, and keeps nothing; holds a newer report as before", async () => {
    const tasks = createRepository();
    const task = await linkedTask(tasks);
    await finishLinearPush(tasks, task, "a", version);
    const seen = (await tasks.getStatusRevision(task.tenantId, task.id, "linearIssueId"))!;

    const refused = [
      await hold(tasks, task, "linearIssueId", seen, { version, waitsForPush: true, now }),
      await hold(tasks, task, "linearIssueId", seen, { version: older, waitsForPush: true, now }),
    ];
    await tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", { token: "b", now });
    refused.push(
      await hold(tasks, task, "linearIssueId", seen, { version: newer, waitsForPush: true, now }),
      await hold(tasks, task, "linearIssueId", seen, { version: null, waitsForPush: true, now }),
    );
    const afterRefused = await tasks.getStatusRevision(task.tenantId, task.id, "linearIssueId");
    await tasks.finishTrackerPush(task.tenantId, task.id, "linearIssueId", "b");
    const held = await hold(tasks, task, "linearIssueId", seen, { version: newer, waitsForPush: true, now });

    expect(refused).toEqual([false, false, false, false]);
    expect(afterRefused).toEqual(seen);
    expect(held).toBe(true);
    expect(await tasks.getStatusRevision(task.tenantId, task.id, "linearIssueId")).toEqual({
      ...seen,
      keptRevision: seen.statusRevision,
    });
    expect(await tasks.getByTenantAndId(task.tenantId, task.id)).toEqual(task);
  });

  it("never shows a Linear version on a Task", async () => {
    const tasks = createRepository();
    const task = await linkedTask(tasks);
    const replacement = `issue-${randomUUID()}`;
    const finished = await finishLinearPush(tasks, task, "a", version);
    const claimed = await tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", { token: "b", now });
    const linked = await tasks.completeTrackerLink(task.tenantId, task.id, "linearIssueId", "b", replacement, undefined, undefined, { issue: newer });
    const reported = await tasks.updateByTenantAndId(task.tenantId, task.id, { status: "done" }, {
      record: replacement,
      version: null,
      waitsForPush: false,
      now,
    });
    const latest = new Date(newer.getTime() + 1);
    const known = await tasks.updateByTenantAndId(task.tenantId, task.id, { assignee: "bob@agency.test" }, {
      record: replacement,
      version: latest,
      waitsForPush: false,
      now,
      known: ["status"],
    });

    const seen = [
      finished?.task,
      claimed?.task,
      linked,
      reported,
      known,
      await tasks.getByTenantAndId(task.tenantId, task.id),
      await tasks.getByLinearIssueId(replacement),
      ...(await tasks.listByTenantAndProject(task.tenantId, task.projectId)),
    ];
    expect(seen).toHaveLength(8);
    expect(await fieldVersions(tasks, task)).toEqual({ status: latest, assignee: latest });
    for (const shown of seen) {
      expect(shown).not.toBeNull();
      expect(Object.keys(shown!).filter((key) => /seen|version/i.test(key))).toEqual([]);
    }
  });

  it("scopes Linear versions and report states to the Tenant and answers null for an unknown or malformed id", async () => {
    const tasks = createRepository();
    const task = await linkedTask(tasks);
    await finishLinearPush(tasks, task, "a", version);
    const report: LinearReport = { record: task.linearIssueId!, version: newer, waitsForPush: true, now };
    const seen = (await tasks.getStatusRevision(task.tenantId, task.id, "linearIssueId"))!;

    expect(await tasks.getLinearReportState("another-tenant", task.id, now)).toBeNull();
    expect(await tasks.getLinearReportState(task.tenantId, missingId, now)).toBeNull();
    expect(await tasks.getLinearReportState(task.tenantId, "not-an-id", now)).toBeNull();
    expect(await tasks.updateByTenantAndId("another-tenant", task.id, { status: "done" }, report)).toBeNull();
    expect(await tasks.updateByTenantAndId(task.tenantId, missingId, { status: "done" }, report)).toBeNull();
    expect(await tasks.updateByTenantAndId(task.tenantId, "not-an-id", { status: "done" }, report)).toBeNull();
    const issueId = task.linearIssueId!;
    expect(await tasks.holdTrackerStatus("another-tenant", task.id, "linearIssueId", issueId, seen, report)).toBe(false);
    expect(await tasks.holdTrackerStatus(task.tenantId, "not-an-id", "linearIssueId", issueId, seen, report)).toBe(false);
    await tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", { token: "b", now });
    expect(await tasks.finishTrackerPush("another-tenant", task.id, "linearIssueId", "b", undefined, undefined, { issue: newer })).toBeNull();
    expect(await tasks.completeTrackerLink("another-tenant", task.id, "linearIssueId", "b", "x", undefined, undefined, { issue: newer })).toBeNull();

    expect(await tasks.getByTenantAndId(task.tenantId, task.id)).toEqual(task);
    expect(await linearVersion(tasks, task)).toEqual(version);
  });

  it("says whether the Task's assignee is a name the last push to Linear matched to no single Linear user", async () => {
    const tasks = createRepository();
    const task = await newTask(tasks, { linearIssueId: `issue-${randomUUID()}` });
    const unmatched = async () => (await tasks.getLinearReportState(task.tenantId, task.id, now))?.assigneeUnmatched;
    const finishWith = async (token: string, match: LinearAssigneeMatch | null) => {
      await tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", { token, now });
      await tasks.finishTrackerPush(task.tenantId, task.id, "linearIssueId", token, match);
    };

    await tasks.updateByTenantAndId(task.tenantId, task.id, { assignee: "tech-lead" });
    const beforeAnyPush = await unmatched();
    await finishWith("a", { name: "tech-lead", userId: null });
    const pushedUnmatched = await unmatched();
    await tasks.updateByTenantAndId(task.tenantId, task.id, { assignee: "carol@agency.test" });
    const assigneeChanged = await unmatched();
    await finishWith("b", { name: "carol@agency.test", userId: "user-carol" });
    const pushedMatched = await unmatched();
    await finishWith("c", null);

    expect([beforeAnyPush, pushedUnmatched, assigneeChanged, pushedMatched]).toEqual([false, true, false, false]);
    expect(await unmatched()).toBe(false);
  });

  it("writes a Linear report that does not wait for a push while a push to Linear holds a live claim, still only on its issue and when newer", async () => {
    const tasks = createRepository();
    const task = await linkedTask(tasks);
    await finishLinearPush(tasks, task, "a", version);
    await tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", { token: "b", now });
    const seen = (await tasks.getStatusRevision(task.tenantId, task.id, "linearIssueId"))!;
    const report = (reported: Date | null, record = task.linearIssueId!): LinearReport => ({
      record,
      version: reported,
      waitsForPush: false,
      now,
    });

    const refused = [
      await tasks.updateByTenantAndId(task.tenantId, task.id, { status: "done" }, report(version)),
      await tasks.updateByTenantAndId(task.tenantId, task.id, { status: "done" }, report(newer, `issue-${randomUUID()}`)),
    ];
    const staleHold = await hold(tasks, task, "linearIssueId", seen, { version: older, waitsForPush: false, now });
    const held = await hold(tasks, task, "linearIssueId", seen, { version: null, waitsForPush: false, now });
    const written = await tasks.updateByTenantAndId(task.tenantId, task.id, { status: "done" }, report(newer));
    const unversioned = await tasks.updateByTenantAndId(task.tenantId, task.id, { assignee: "bob@agency.test" }, report(null));

    expect(refused).toEqual([null, null]);
    expect(staleHold).toBe(false);
    expect(held).toBe(true);
    expect(written).toMatchObject({ status: "done" });
    expect(unversioned).toMatchObject({ status: "done", assignee: "bob@agency.test" });
    // The push still holds its claim, and the version is still the one a push kept.
    expect(await tasks.getLinearReportState(task.tenantId, task.id, now)).toMatchObject({ pushLive: true, seenAt: version });
  });

  it("saves each field's Linear version with the finish of a push, only forward, apart from the issue's and from each other", async () => {
    const tasks = createRepository();
    const task = await linkedTask(tasks);
    const state = () => tasks.getLinearReportState(task.tenantId, task.id, now);

    await finishLinearPush(tasks, task, "a", { status: version });
    const statusOnly = await state();
    await finishLinearPush(tasks, task, "b", { issue: older, status: older, assignee: older });
    const afterOlder = await state();
    await finishLinearPush(tasks, task, "c", { assignee: newer });
    await finishLinearPush(tasks, task, "d");

    expect(statusOnly).toMatchObject({ seenAt: null, fieldSeenAt: { status: version, assignee: null } });
    expect(afterOlder).toMatchObject({ seenAt: older, fieldSeenAt: { status: version, assignee: older } });
    expect(await state()).toMatchObject({ seenAt: older, fieldSeenAt: { status: version, assignee: newer } });
  });

  it("replaces each field's Linear version with the link of a new issue, and forgets each the link does not bring", async () => {
    const tasks = createRepository();
    const task = await linkedTask(tasks);
    await finishLinearPush(tasks, task, "a", { issue: newer, status: newer, assignee: newer });
    const replacement = `issue-${randomUUID()}`;

    await tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", { token: "b", now });
    await tasks.completeTrackerLink(task.tenantId, task.id, "linearIssueId", "b", replacement, undefined, undefined, { status: older });

    expect(await tasks.getLinearReportState(task.tenantId, task.id, now)).toMatchObject({
      record: replacement,
      seenAt: null,
      fieldSeenAt: { status: older, assignee: null },
    });
  });

  it("keeps a Linear report's version for each field it sets or names as known, only forward, and never moves the issue's version", async () => {
    const tasks = createRepository();
    const task = await linkedTask(tasks);
    await finishLinearPush(tasks, task, "a", { issue: older, status: older, assignee: older });
    const report = (reported: Date | null, known?: LinearReport["known"]): LinearReport => ({
      record: task.linearIssueId!,
      version: reported,
      waitsForPush: true,
      now,
      ...(known === undefined ? {} : { known }),
    });
    const write = (patch: Parameters<TaskRepository["updateByTenantAndId"]>[2], linearReport: LinearReport) =>
      tasks.updateByTenantAndId(task.tenantId, task.id, patch, linearReport);

    const applied = await write({ status: "done" }, report(version));
    const afterApplied = await fieldVersions(tasks, task);
    const noted = await write({}, report(newer, ["assignee"]));
    const notBack = await write({}, report(new Date(older.getTime() + 1), ["status", "assignee"]));
    const unversioned = await write({}, report(null, ["status"]));

    expect(applied).toMatchObject({ status: "done" });
    expect(afterApplied).toEqual({ status: version, assignee: older });
    // A write that only keeps versions changes no field and no updatedAt.
    expect([noted, notBack, unversioned]).toEqual([applied, applied, applied]);
    expect(await fieldVersions(tasks, task)).toEqual({ status: version, assignee: newer });
    expect(await linearVersion(tasks, task)).toEqual(older);
    expect(await tasks.getByTenantAndId(task.tenantId, task.id)).toEqual(applied);
  });

  it("refuses a Linear report that sets a field whose version is stored and no older, writing nothing, and writes one that sets another field", async () => {
    const tasks = createRepository();
    const task = await linkedTask(tasks);
    await finishLinearPush(tasks, task, "a", { status: version });
    const stored = (await tasks.getByTenantAndId(task.tenantId, task.id))!;
    const report = (reported: Date): LinearReport => ({ record: task.linearIssueId!, version: reported, waitsForPush: true, now });

    const refused = [
      await tasks.updateByTenantAndId(task.tenantId, task.id, { status: "done" }, report(version)),
      await tasks.updateByTenantAndId(task.tenantId, task.id, { status: "done", assignee: "bob@agency.test" }, report(older)),
    ];
    const afterRefused = await tasks.getByTenantAndId(task.tenantId, task.id);
    const other = await tasks.updateByTenantAndId(task.tenantId, task.id, { assignee: "bob@agency.test" }, report(older));

    expect(refused).toEqual([null, null]);
    expect(afterRefused).toEqual(stored);
    expect(other).toMatchObject({ status: "todo", assignee: "bob@agency.test" });
    expect(await fieldVersions(tasks, task)).toEqual({ status: version, assignee: older });
  });

  it("keeps a Linear hold's version for the status, holds a report no older than it again, and refuses an older one", async () => {
    const tasks = createRepository();
    const task = await linkedTask(tasks);
    const read = async () => (await tasks.getStatusRevision(task.tenantId, task.id, "linearIssueId"))!;
    const report = (reported: Date) => ({ version: reported, waitsForPush: true, now });

    const held = await hold(tasks, task, "linearIssueId", await read(), report(version));
    const heldAgain = await hold(tasks, task, "linearIssueId", await read(), report(version));
    const olderRefused = await hold(tasks, task, "linearIssueId", await read(), report(older));

    expect([held, heldAgain, olderRefused]).toEqual([true, true, false]);
    expect(await fieldVersions(tasks, task)).toEqual({ status: version, assignee: null });
    expect(await linearVersion(tasks, task)).toBeNull();
  });

  it("forgets the Linear assignee match with a Linear report showing another user than it names, and keeps it through any other write", async () => {
    const tasks = createRepository();
    const task = await linkedTask(tasks);
    const match = { name: "alice@agency.test", userId: "user-alice" };
    await tasks.updateByTenantAndId(task.tenantId, task.id, { assignee: "alice@agency.test" });
    await tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", { token: "a", now });
    await tasks.finishTrackerPush(task.tenantId, task.id, "linearIssueId", "a", match);
    const saved = () => tasks.getLinearAssigneeMatch(task.tenantId, task.id);
    const report = (assigneeId?: string | null, record = task.linearIssueId!): LinearReport => ({
      record,
      version: null,
      waitsForPush: true,
      now,
      ...(assigneeId === undefined ? {} : { assigneeId }),
    });

    await tasks.updateByTenantAndId(task.tenantId, task.id, { status: "done" }, report());
    const afterStatus = await saved();
    await tasks.updateByTenantAndId(task.tenantId, task.id, { assignee: "carol@agency.test" }, report("user-carol", `issue-${randomUUID()}`));
    const afterRefused = await saved();
    await tasks.updateByTenantAndId(task.tenantId, task.id, { assignee: "bob@agency.test" });
    const afterSave = await saved();
    await tasks.updateByTenantAndId(task.tenantId, task.id, {}, { ...report("user-alice"), known: ["assignee"] });
    const afterSameUser = await saved();
    const forgotten = await tasks.updateByTenantAndId(
      task.tenantId,
      task.id,
      { status: "in_progress", assignee: "carol@agency.test" },
      report("user-carol"),
    );

    expect([afterStatus, afterRefused, afterSave, afterSameUser]).toEqual([match, match, match, match]);
    expect(forgotten).toMatchObject({ status: "in_progress", assignee: "carol@agency.test" });
    expect(await saved()).toBeNull();
  });

  it("forgets a match for someone with a Linear report showing no one, and one for no one with a report showing someone", async () => {
    const tasks = createRepository();
    const assigned = await linkedTask(tasks);
    const unassigned = await linkedTask(tasks);
    const finishWith = async (task: Task, match: LinearAssigneeMatch) => {
      await tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", { token: "a", now });
      await tasks.finishTrackerPush(task.tenantId, task.id, "linearIssueId", "a", match);
    };
    const showing = (task: Task, assigneeId: string | null): LinearReport => ({
      record: task.linearIssueId!,
      version: null,
      waitsForPush: false,
      now,
      known: ["assignee"],
      assigneeId,
    });
    await finishWith(assigned, { name: "alice@agency.test", userId: "user-alice" });
    await finishWith(unassigned, { name: null, userId: null });

    await tasks.updateByTenantAndId(unassigned.tenantId, unassigned.id, {}, showing(unassigned, null));
    const keptForNoOne = await tasks.getLinearAssigneeMatch(unassigned.tenantId, unassigned.id);
    await tasks.updateByTenantAndId(assigned.tenantId, assigned.id, {}, showing(assigned, null));
    await tasks.updateByTenantAndId(unassigned.tenantId, unassigned.id, {}, showing(unassigned, "user-alice"));

    expect(keptForNoOne).toEqual({ name: null, userId: null });
    expect(await tasks.getLinearAssigneeMatch(assigned.tenantId, assigned.id)).toBeNull();
    expect(await tasks.getLinearAssigneeMatch(unassigned.tenantId, unassigned.id)).toBeNull();
  });

  it("answers with a claim to Linear whether Linear holds the Task's assignee: the last push saved it, Linear took it, and no later version of it is known", async () => {
    const tasks = createRepository();
    const assigned = await newTask(tasks, { linearIssueId: `issue-${randomUUID()}` });
    await tasks.updateByTenantAndId(assigned.tenantId, assigned.id, { assignee: "alice@agency.test" });
    const unassigned = await newTask(tasks, { linearIssueId: `issue-${randomUUID()}` });
    let tokens = 0;
    /**
     * Finishes a push to Linear that saved `match` with the assignee's version
     * `at`, then answers what the next claim of `tracker` says.
     */
    const after = async (
      task: Task,
      match: LinearAssigneeMatch | null | undefined,
      { tracker = "linearIssueId", at = version }: { tracker?: TrackerLinkField; at?: Date | null } = {},
    ) => {
      const token = `t${(tokens += 1)}`;
      await tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", { token, now });
      await tasks.finishTrackerPush(task.tenantId, task.id, "linearIssueId", token, match, undefined, at === null ? undefined : { assignee: at });
      const claimed = await tasks.claimTrackerPush(task.tenantId, task.id, tracker, { token: `${token}-next`, now });
      await tasks.finishTrackerPush(task.tenantId, task.id, tracker, `${token}-next`);
      return claimed?.assigneeMirrored;
    };
    const alice = { name: "alice@agency.test", userId: "user-alice" };
    const nobody = { name: null, userId: null };

    expect(await after(assigned, undefined)).toBeNull();
    expect(await after(assigned, alice)).toEqual(alice);
    expect(await after(assigned, undefined, { tracker: "mondayItemId" })).toBeNull();
    expect(await after(assigned, { name: "alice@agency.test", userId: null })).toBeNull();
    expect(await after(assigned, { name: "ALICE@agency.test", userId: "user-alice" })).toBeNull();
    expect(await after(assigned, nobody)).toBeNull();
    expect(await after(assigned, alice, { at: null })).toBeNull();
    expect(await after(unassigned, nobody, { at: newer })).toEqual(nobody);
    expect(await tasks.getLinearAssigneeMatch(unassigned.tenantId, unassigned.id)).toEqual(nobody);
    expect(await after(unassigned, alice)).toBeNull();
    expect(await after(unassigned, null)).toBeNull();
  });

  it("stops answering that Linear holds the assignee once a later version of it is known, and answers so again after a push saves a later match", async () => {
    const tasks = createRepository();
    const task = await linkedTask(tasks);
    await tasks.updateByTenantAndId(task.tenantId, task.id, { assignee: "alice@agency.test" });
    const alice = { name: "alice@agency.test", userId: "user-alice" };
    const claim = async (token: string) => {
      const claimed = await tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", { token, now });
      return claimed?.assigneeMirrored;
    };
    const finish = (token: string, match?: LinearAssigneeMatch, at?: Date) =>
      tasks.finishTrackerPush(task.tenantId, task.id, "linearIssueId", token, match, undefined, at === undefined ? undefined : { assignee: at });
    await claim("a");
    await finish("a", alice, version);

    // A report of the assignee newer than that push's answer, of the same user, as Linear's echo of a later change.
    await tasks.updateByTenantAndId(task.tenantId, task.id, {}, {
      record: task.linearIssueId!,
      version: newer,
      waitsForPush: false,
      now,
      known: ["assignee"],
      assigneeId: "user-alice",
    });
    const afterLater = await claim("b");
    await finish("b", alice, newer);
    const afterSaved = await claim("c");
    await finish("c", undefined, new Date(newer.getTime() + 1));
    const afterLeftOut = await claim("d");

    expect(afterLater).toBeNull();
    expect(afterSaved).toEqual(alice);
    // A version given without a match moves the assignee's version past the match's.
    expect(afterLeftOut).toBeNull();
  });

  it("does not answer that Linear holds the assignee with a claim that replaced an expired one, and answers it again after the next push saves its match", async () => {
    const tasks = createRepository();
    const task = await linkedTask(tasks);
    await tasks.updateByTenantAndId(task.tenantId, task.id, { assignee: "alice@agency.test" });
    const alice = { name: "alice@agency.test", userId: "user-alice" };
    const claim = async (token: string, at = now) =>
      (await tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", { token, now: at }))?.assigneeMirrored;
    await claim("a");
    await tasks.finishTrackerPush(task.tenantId, task.id, "linearIssueId", "a", alice, undefined, { assignee: version });

    // A push that may have sent Linear another assignee stops before its finish.
    const beforeStop = await claim("stopped");
    const takenOver = await claim("takeover", later(TRACKER_LINK_CLAIM_TTL_MS));
    await tasks.finishTrackerPush(task.tenantId, task.id, "linearIssueId", "takeover", alice, undefined, { assignee: newer });
    const afterSaved = await claim("next", later(TRACKER_LINK_CLAIM_TTL_MS));

    expect(beforeStop).toEqual(alice);
    expect(takenOver).toBeNull();
    expect(afterSaved).toEqual(alice);
    expect(await tasks.getLinearAssigneeMatch(task.tenantId, task.id)).toEqual(alice);
  });
};
