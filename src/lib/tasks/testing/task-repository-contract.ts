import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import {
  TRACKER_LINK_CLAIM_TTL_MS,
  type TaskRepository,
  type TrackerLinkField,
} from "../task-repository";

// Registers the tracker-link claim cases every TaskRepository has to pass.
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
    "lets one of two saves claim the %s link, and links it once",
    async (field) => {
      const tasks = createRepository();
      const task = await newTask(tasks);

      const [first, second] = await Promise.all([
        tasks.claimTrackerLink(task.tenantId, task.id, field, { expected: null, token: "a", now }),
        tasks.claimTrackerLink(task.tenantId, task.id, field, { expected: null, token: "b", now }),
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

  it("keeps the two trackers' claims apart", async () => {
    const tasks = createRepository();
    const task = await newTask(tasks);

    const monday = await tasks.claimTrackerLink(task.tenantId, task.id, "mondayItemId", {
      expected: null,
      token: "monday",
      now,
    });
    const linear = await tasks.claimTrackerLink(task.tenantId, task.id, "linearIssueId", {
      expected: null,
      token: "linear",
      now,
    });
    await tasks.completeTrackerLink(task.tenantId, task.id, "mondayItemId", "monday", "123");
    const both = await tasks.completeTrackerLink(task.tenantId, task.id, "linearIssueId", "linear", "abc");

    expect(monday).not.toBeNull();
    expect(linear).not.toBeNull();
    expect(both).toMatchObject({ mondayItemId: "123", linearIssueId: "abc" });
  });

  it("refuses a claim once the link is no longer the one the save read", async () => {
    const tasks = createRepository();
    const task = await newTask(tasks, { mondayItemId: "mon-3" });

    const stale = await tasks.claimTrackerLink(task.tenantId, task.id, "mondayItemId", {
      expected: null,
      token: "a",
      now,
    });
    const standIn = await tasks.claimTrackerLink(task.tenantId, task.id, "mondayItemId", {
      expected: "mon-3",
      token: "b",
      now,
    });

    expect(stale).toBeNull();
    expect(standIn).toMatchObject({ id: task.id, mondayItemId: "mon-3" });
  });

  it("lets a later save take over a claim older than the claim lifetime", async () => {
    const tasks = createRepository();
    const task = await newTask(tasks);
    await tasks.claimTrackerLink(task.tenantId, task.id, "linearIssueId", { expected: null, token: "a", now });

    const early = await tasks.claimTrackerLink(task.tenantId, task.id, "linearIssueId", {
      expected: null,
      token: "b",
      now: later(TRACKER_LINK_CLAIM_TTL_MS - 1),
    });
    const takeover = await tasks.claimTrackerLink(task.tenantId, task.id, "linearIssueId", {
      expected: null,
      token: "c",
      now: later(TRACKER_LINK_CLAIM_TTL_MS),
    });

    expect(early).toBeNull();
    expect(takeover).not.toBeNull();
    expect(await tasks.completeTrackerLink(task.tenantId, task.id, "linearIssueId", "a", "x")).toBeNull();
    expect(
      await tasks.completeTrackerLink(task.tenantId, task.id, "linearIssueId", "c", "y"),
    ).toMatchObject({ linearIssueId: "y" });
  });

  it("frees a released claim for the next save, and ignores a release with another token", async () => {
    const tasks = createRepository();
    const task = await newTask(tasks);
    await tasks.claimTrackerLink(task.tenantId, task.id, "mondayItemId", { expected: null, token: "a", now });

    await tasks.releaseTrackerLink(task.tenantId, task.id, "mondayItemId", "other");
    const blocked = await tasks.claimTrackerLink(task.tenantId, task.id, "mondayItemId", {
      expected: null,
      token: "b",
      now,
    });
    await tasks.releaseTrackerLink(task.tenantId, task.id, "mondayItemId", "a");
    const freed = await tasks.claimTrackerLink(task.tenantId, task.id, "mondayItemId", {
      expected: null,
      token: "c",
      now,
    });

    expect(blocked).toBeNull();
    expect(freed).not.toBeNull();
  });

  it("returns every save made while the claim was held when it links", async () => {
    const tasks = createRepository();
    const task = await newTask(tasks);
    await tasks.claimTrackerLink(task.tenantId, task.id, "mondayItemId", { expected: null, token: "a", now });
    await tasks.updateByTenantAndId(task.tenantId, task.id, { status: "done", assignee: "bob@agency.test" });

    const linked = await tasks.completeTrackerLink(task.tenantId, task.id, "mondayItemId", "a", "123");

    expect(linked).toMatchObject({ status: "done", assignee: "bob@agency.test", mondayItemId: "123" });
  });

  it("does not show a claim on the Task", async () => {
    const tasks = createRepository();
    const task = await newTask(tasks);

    const claimed = await tasks.claimTrackerLink(task.tenantId, task.id, "mondayItemId", {
      expected: null,
      token: "a",
      now,
    });

    expect(Object.keys(claimed!).sort()).toEqual(Object.keys(task).sort());
  });

  it("scopes claims to the Tenant and answers null for an unknown or malformed id", async () => {
    const tasks = createRepository();
    const task = await newTask(tasks);
    const claim = { expected: null, token: "a", now };

    expect(await tasks.claimTrackerLink("another-tenant", task.id, "mondayItemId", claim)).toBeNull();
    expect(await tasks.claimTrackerLink(task.tenantId, missingId, "mondayItemId", claim)).toBeNull();
    expect(await tasks.claimTrackerLink(task.tenantId, "not-an-id", "mondayItemId", claim)).toBeNull();
    expect(await tasks.completeTrackerLink(task.tenantId, "not-an-id", "mondayItemId", "a", "1")).toBeNull();
    await expect(
      tasks.releaseTrackerLink(task.tenantId, "not-an-id", "mondayItemId", "a"),
    ).resolves.toBeUndefined();

    await tasks.claimTrackerLink(task.tenantId, task.id, "mondayItemId", claim);
    expect(await tasks.completeTrackerLink("another-tenant", task.id, "mondayItemId", "a", "1")).toBeNull();
    expect((await tasks.getByTenantAndId(task.tenantId, task.id))?.mondayItemId).toBeNull();
  });
};
