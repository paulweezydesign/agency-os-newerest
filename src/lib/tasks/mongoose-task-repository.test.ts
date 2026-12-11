import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMongooseTaskRepository } from "./mongoose-task-repository";
import { getTaskModel } from "./task-model";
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
});
