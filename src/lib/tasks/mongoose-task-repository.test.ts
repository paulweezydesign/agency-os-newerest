import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createMongooseTaskRepository } from "./mongoose-task-repository";
import { getTaskModel } from "./task-model";
import { TRACKER_LINK_CLAIM_TTL_MS } from "./task-repository";
import { registerTaskRepositoryContract } from "./testing/task-repository-contract";

const uri = process.env.MONGODB_TEST_URI;
// Explicit opt-in; never connect to a production or remote database from this suite.
const enabled =
  !!uri &&
  /^mongodb:\/\/(127\.0\.0\.1|localhost):\d+\/[^?]*test[^?]*(\?|$)/.test(uri);
const tenantPrefix = `task-repository-test-${randomUUID()}-`;

describe.skipIf(!enabled)("Mongoose Task repository (opt-in)", () => {
  beforeAll(async () => {
    await mongoose.connect(uri!);
    await getTaskModel().init();
  });
  afterAll(async () => {
    await getTaskModel().deleteMany({ tenantId: { $regex: `^${tenantPrefix}` } });
    await mongoose.disconnect();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // Linked to a record in each tracker, as a Task is when a tracker reports its status.
  const newTask = (tasks: ReturnType<typeof createMongooseTaskRepository>) =>
    tasks.create({
      tenantId: `${tenantPrefix}${randomUUID()}`,
      projectId: "project-synthetic",
      title: "Draft homepage",
      description: "Agency scope",
      status: "todo",
      assignee: null,
      mondayItemId: `item-${randomUUID()}`,
      linearIssueId: `issue-${randomUUID()}`,
    });

  registerTaskRepositoryContract(createMongooseTaskRepository, {
    tenantPrefix,
    missingId: new mongoose.Types.ObjectId().toString(),
  });

  it("reads a claim stored as { token, at }, before claims carried a mark", async () => {
    const tasks = createMongooseTaskRepository();
    const task = await tasks.create({
      tenantId: `${tenantPrefix}${randomUUID()}`,
      projectId: "project-synthetic",
      title: "Draft homepage",
      description: "Agency scope",
      status: "todo",
      assignee: null,
    });
    const at = new Date();
    const storeLegacyClaim = (token: string) =>
      getTaskModel().collection.updateOne(
        { _id: new mongoose.Types.ObjectId(task.id) },
        { $set: { linearLinkClaim: { token, at } } },
      );

    await storeLegacyClaim("unmarked");
    const blocked = await tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", {
      token: "b",
      now: at,
    });
    const unmarked = await tasks.finishTrackerPush(task.tenantId, task.id, "linearIssueId", "unmarked");
    await storeLegacyClaim("marked");
    const heldSince = await tasks.markTrackerPushPending(task.tenantId, task.id, "linearIssueId", at);
    const marked = await tasks.finishTrackerPush(task.tenantId, task.id, "linearIssueId", "marked");

    expect(blocked).toBeNull();
    expect(unmarked).toEqual({ task, pending: false });
    expect(heldSince).toEqual(at);
    expect(marked).toEqual({ task, pending: true });
  });

  it("stores the Linear assignee match beside the Task and reads one missing a part as none", async () => {
    const tasks = createMongooseTaskRepository();
    const task = await tasks.create({
      tenantId: `${tenantPrefix}${randomUUID()}`,
      projectId: "project-synthetic",
      title: "Draft homepage",
      description: "Agency scope",
      status: "todo",
      assignee: "carol@agency.test",
    });
    const _id = new mongoose.Types.ObjectId(task.id);
    await tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", { token: "a", now: new Date() });
    await tasks.finishTrackerPush(task.tenantId, task.id, "linearIssueId", "a", {
      name: "carol@agency.test",
      userId: null,
    });
    const stored = await getTaskModel().collection.findOne({ _id });

    await getTaskModel().collection.updateOne({ _id }, { $set: { linearAssignee: { name: "jdoe" } } });
    const withoutUser = await tasks.getLinearAssigneeMatch(task.tenantId, task.id);
    await getTaskModel().collection.updateOne({ _id }, { $set: { linearAssignee: { userId: "user-alice" } } });
    const withoutName = await tasks.getLinearAssigneeMatch(task.tenantId, task.id);

    expect(stored?.linearAssignee).toEqual({ name: "carol@agency.test", userId: null });
    expect(stored?.updatedAt).toEqual(new Date(task.updatedAt));
    expect(withoutUser).toBeNull();
    expect(withoutName).toBeNull();
  });

  it("stores the status revisions beside the Task, reads a Task stored without them as revision 0, and keeps updatedAt", async () => {
    const tasks = createMongooseTaskRepository();
    const task = await newTask(tasks);
    const _id = new mongoose.Types.ObjectId(task.id);
    const raw = () => getTaskModel().collection.findOne({ _id });
    const before = await raw();

    const first = await tasks.claimTrackerPush(task.tenantId, task.id, "mondayItemId", { token: "a", now: new Date() });
    await tasks.finishTrackerPush(task.tenantId, task.id, "mondayItemId", "a", undefined, first!.statusRevision);
    const kept = await raw();
    await tasks.updateByTenantAndId(task.tenantId, task.id, { status: "todo", title: "Ship homepage" });
    const sameStatus = await raw();
    await tasks.updateByTenantAndId(task.tenantId, task.id, { status: "done" });
    const changed = await raw();

    expect(before).not.toHaveProperty("statusRevision");
    expect(first).toMatchObject({ statusRevision: 0, statusMirrored: false });
    expect(kept).toMatchObject({ mondayStatusRevision: 0, updatedAt: new Date(task.updatedAt) });
    expect(kept).not.toHaveProperty("linearStatusRevision");
    expect(sameStatus).not.toHaveProperty("statusRevision");
    expect(changed).toMatchObject({ statusRevision: 1, status: "done", mondayStatusRevision: 0 });
  });

  it("saves a status in one write that keeps no tracker's revision, leaves an absent revision absent when the status stays, and stores values as given", async () => {
    const tasks = createMongooseTaskRepository();
    const task = await newTask(tasks);
    const _id = new mongoose.Types.ObjectId(task.id);
    const raw = () => getTaskModel().collection.findOne({ _id });
    await new Promise((resolve) => setTimeout(resolve, 5));

    // Values an update pipeline would otherwise read as a field path or a variable.
    const unchanged = await tasks.updateByTenantAndId(task.tenantId, task.id, { status: "todo", assignee: "$status" });
    const afterUnchanged = await raw();
    const changed = await tasks.updateByTenantAndId(task.tenantId, task.id, {
      status: "done",
      assignee: "$$REMOVE",
      title: undefined,
    });
    const afterChanged = await raw();

    expect(unchanged).toMatchObject({ status: "todo", assignee: "$status" });
    expect(afterUnchanged).toMatchObject({ status: "todo", assignee: "$status", title: "Draft homepage" });
    expect(afterUnchanged).not.toHaveProperty("statusRevision");
    expect(afterUnchanged?.updatedAt.getTime()).toBeGreaterThan(new Date(task.updatedAt).getTime());
    expect(changed).toMatchObject({ status: "done", assignee: "$$REMOVE", title: "Draft homepage" });
    expect(afterChanged).toMatchObject({ status: "done", statusRevision: 1 });
    expect(afterChanged).not.toHaveProperty("linearStatusRevision");
    expect(afterChanged).not.toHaveProperty("mondayStatusRevision");
  });

  it("holds in one write that sets only the tracker's kept revision, with updatedAt as it was, for a Task stored without a revision", async () => {
    const tasks = createMongooseTaskRepository();
    const task = await newTask(tasks);
    const _id = new mongoose.Types.ObjectId(task.id);
    const raw = () => getTaskModel().collection.findOne({ _id });
    const before = await raw();
    await new Promise((resolve) => setTimeout(resolve, 5));
    const updateOne = vi.spyOn(getTaskModel(), "updateOne");

    const seen = await tasks.getStatusRevision(task.tenantId, task.id, "mondayItemId");
    const held = await tasks.holdTrackerStatus(task.tenantId, task.id, "mondayItemId", task.mondayItemId!, seen!);
    const afterHold = await raw();
    const refused = await tasks.holdTrackerStatus(task.tenantId, task.id, "linearIssueId", task.linearIssueId!, {
      status: "done",
      statusRevision: 0,
      keptRevision: null,
    });
    const afterRefused = await raw();

    expect(before).not.toHaveProperty("statusRevision");
    expect(seen).toEqual({ status: "todo", statusRevision: 0, keptRevision: null });
    expect(held).toBe(true);
    expect(refused).toBe(false);
    expect(updateOne).toHaveBeenCalledTimes(2);
    expect(afterHold).toEqual({ ...before, mondayStatusRevision: 0 });
    expect(afterRefused).toEqual(afterHold);
  });

  it("keeps a revision a hold stored when the next status save lands, and holds again at the new revision", async () => {
    const tasks = createMongooseTaskRepository();
    const task = await newTask(tasks);
    const _id = new mongoose.Types.ObjectId(task.id);
    const raw = () => getTaskModel().collection.findOne({ _id });

    const first = { status: "todo", statusRevision: 0, keptRevision: null } as const;
    await tasks.holdTrackerStatus(task.tenantId, task.id, "linearIssueId", task.linearIssueId!, first);
    await tasks.updateByTenantAndId(task.tenantId, task.id, { status: "in_progress" });
    const afterSave = await raw();
    const stale = await tasks.holdTrackerStatus(task.tenantId, task.id, "linearIssueId", task.linearIssueId!, { ...first, keptRevision: 0 });
    const current = (await tasks.getStatusRevision(task.tenantId, task.id, "linearIssueId"))!;
    const again = await tasks.holdTrackerStatus(task.tenantId, task.id, "linearIssueId", task.linearIssueId!, current);

    expect(afterSave).toMatchObject({ statusRevision: 1, linearStatusRevision: 0 });
    expect(stale).toBe(false);
    expect(current).toEqual({ status: "in_progress", statusRevision: 1, keptRevision: 0 });
    expect(again).toBe(true);
    expect(await raw()).toMatchObject({ statusRevision: 1, linearStatusRevision: 1 });
  });

  it("reads a Task stored before Linear versions as having none, and writes a Linear report to it", async () => {
    const tasks = createMongooseTaskRepository();
    const tenantId = `${tenantPrefix}${randomUUID()}`;
    const issueId = `issue-${randomUUID()}`;
    const at = new Date();
    // As stored before this change: no version, no revisions, a claim without a mark.
    const { insertedId } = await getTaskModel().collection.insertOne({
      tenantId,
      projectId: "project-synthetic",
      title: "Draft homepage",
      description: "Agency scope",
      status: "todo",
      assignee: null,
      mondayItemId: null,
      linearIssueId: issueId,
      linearLinkClaim: { token: "stopped", at: new Date(at.getTime() - TRACKER_LINK_CLAIM_TTL_MS) },
      createdAt: at,
      updatedAt: at,
    });
    const id = insertedId.toString();

    const state = await tasks.getLinearReportState(tenantId, id, at);
    const written = await tasks.updateByTenantAndId(tenantId, id, { status: "done" }, {
      record: issueId,
      version: new Date("2026-12-10T11:00:00.000Z"),
      waitsForPush: true,
      now: at,
    });

    expect(state).toEqual({
      record: issueId,
      pushLive: false,
      seenAt: null,
      fieldSeenAt: { status: null, assignee: null },
      assigneeUnmatched: false,
    });
    expect(written).toMatchObject({ id, status: "done" });
    const stored = await getTaskModel().collection.findOne({ _id: insertedId });
    expect(stored).not.toHaveProperty("linearSeenAt");
    expect(stored?.linearStatusSeenAt).toEqual(new Date("2026-12-10T11:00:00.000Z"));
  });

  it("stores Linear's versions as dates beside the Task, keeping updatedAt", async () => {
    const tasks = createMongooseTaskRepository();
    const task = await newTask(tasks);
    const version = new Date("2026-11-06T14:30:00.123Z");

    await tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", { token: "a", now: new Date() });
    await tasks.finishTrackerPush(task.tenantId, task.id, "linearIssueId", "a", undefined, undefined, {
      issue: version,
      status: version,
      assignee: version,
    });
    const stored = await getTaskModel().collection.findOne({ _id: new mongoose.Types.ObjectId(task.id) });

    for (const path of ["linearSeenAt", "linearStatusSeenAt", "linearAssigneeSeenAt"]) {
      expect(stored?.[path]).toBeInstanceOf(Date);
      expect(stored?.[path]).toEqual(version);
    }
    expect(stored?.updatedAt).toEqual(new Date(task.updatedAt));
    expect(stored).not.toHaveProperty("mondaySeenAt");
  });

  it("keeps a Linear report's version without changing the Task or its updatedAt, and stores a match for no one", async () => {
    const tasks = createMongooseTaskRepository();
    const task = await newTask(tasks);
    const version = new Date("2026-11-06T14:30:00.123Z");
    await tasks.claimTrackerPush(task.tenantId, task.id, "linearIssueId", { token: "a", now: new Date() });
    await tasks.finishTrackerPush(task.tenantId, task.id, "linearIssueId", "a", { name: null, userId: null });
    const before = await getTaskModel().collection.findOne({ _id: new mongoose.Types.ObjectId(task.id) });

    const noted = await tasks.updateByTenantAndId(task.tenantId, task.id, {}, {
      record: task.linearIssueId!,
      version,
      waitsForPush: false,
      now: new Date(),
      known: ["status", "assignee"],
    });
    const after = await getTaskModel().collection.findOne({ _id: new mongoose.Types.ObjectId(task.id) });

    expect(noted).toEqual(task);
    expect(before?.linearAssignee).toEqual({ name: null, userId: null });
    expect(after).toEqual({ ...before, linearStatusSeenAt: version, linearAssigneeSeenAt: version });
  });

  /**
   * Runs `before[n]` just before the n-th findOneAndUpdate the repository
   * sends from now on reaches MongoDB, and counts them.
   */
  const interleave = (before: Record<number, () => Promise<unknown>>) => {
    const model = getTaskModel();
    const original = model.findOneAndUpdate.bind(model);
    const counted = { calls: 0 };
    vi.spyOn(model, "findOneAndUpdate").mockImplementation(((...args: Parameters<typeof original>) => {
      counted.calls += 1;
      const run = before[counted.calls];
      if (run === undefined) return original(...args);
      return {
        exec: async () => {
          await run();
          return original(...args).exec();
        },
      };
    }) as unknown as typeof model.findOneAndUpdate);
    return counted;
  };

  it("saves a status the Task already has in one write that moves no revision, while Monday.com reports a change and its reversal, then Stuck", async () => {
    const tasks = createMongooseTaskRepository();
    const task = await newTask(tasks);
    const _id = new mongoose.Types.ObjectId(task.id);
    // Monday.com reports done, then todo again, each keeping nothing, then
    // Stuck, which is held: just before the save's write, and once more
    // around its second and third writes, if it makes more than one.
    const report = (status: string) => () =>
      getTaskModel().collection.updateOne({ _id }, [
        { $set: { status, statusRevision: { $add: [{ $ifNull: ["$statusRevision", 0] }, 1] } } },
      ]);
    const stuck = async () => {
      const seen = (await tasks.getStatusRevision(task.tenantId, task.id, "mondayItemId"))!;
      await tasks.holdTrackerStatus(task.tenantId, task.id, "mondayItemId", task.mondayItemId!, seen);
    };
    const counted = interleave({
      1: async () => {
        await report("done")();
        await report("todo")();
        await stuck();
      },
      2: report("done"),
      3: async () => {
        await report("todo")();
        await stuck();
      },
    });

    // An AgencyOS save of the title that sends the status the form shows.
    const saved = await tasks.updateByTenantAndId(task.tenantId, task.id, { status: "todo", title: "Ship homepage" });
    vi.restoreAllMocks();
    const raw = await getTaskModel().collection.findOne({ _id });
    const claimed = (await tasks.claimTrackerPush(task.tenantId, task.id, "mondayItemId", { token: "b", now: new Date() }))!;

    expect(saved).toMatchObject({ status: "todo", title: "Ship homepage" });
    expect(raw).toMatchObject({ statusRevision: 2, mondayStatusRevision: 2 });
    // The next push leaves Monday.com's label (Stuck) as it is.
    expect(claimed).toMatchObject({ statusMirrored: true, task: { status: "todo", title: "Ship homepage" } });
    expect(counted.calls).toBe(1);
  });

  it("moves the status revision on when another save changes the status just before a save's write", async () => {
    const tasks = createMongooseTaskRepository();
    const task = await newTask(tasks);
    const _id = new mongoose.Types.ObjectId(task.id);
    // Just before the save's write, another save moves the status to done,
    // and a push to Monday.com sends it and keeps its revision.
    const counted = interleave({
      1: () =>
        getTaskModel().collection.updateOne(
          { _id },
          { $set: { status: "done", mondayStatusRevision: 1 }, $inc: { statusRevision: 1 } },
        ),
    });

    const saved = await tasks.updateByTenantAndId(task.tenantId, task.id, { status: "todo", title: "Ship homepage" });
    vi.restoreAllMocks();
    const claimed = await tasks.claimTrackerPush(task.tenantId, task.id, "mondayItemId", { token: "a", now: new Date() });

    expect(counted.calls).toBe(1);
    expect(saved).toMatchObject({ status: "todo", title: "Ship homepage" });
    expect(claimed).toMatchObject({ statusRevision: 2, statusMirrored: false, task: { status: "todo" } });
  });
});
