import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import {
  TRACKER_LINK_CLAIM_TTL_MS,
  type TaskRepository,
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
  const now = new Date("2026-12-10T12:00:00.000Z");
  const later = (ms: number) => new Date(now.getTime() + ms);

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

    expect(monday).toEqual(saved);
    expect(linear).toEqual(saved);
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
    expect(next).toEqual(saved);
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
    expect(next).toEqual(linked);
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

    expect(claimed).toEqual(task);
    expect(finished?.task).toEqual(task);
    expect(await tasks.getByTenantAndId(task.tenantId, task.id)).toEqual(task);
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
};
