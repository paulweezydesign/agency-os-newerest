import { afterEach, describe, expect, it, vi } from "vitest";
import type { Task } from "./schemas";

const request = vi.hoisted(() => ({
  active: false,
  scheduled: [] as Array<() => Promise<void>>,
}));
// Inside a request Next.js keeps the callback for later; outside one, after() throws.
vi.mock("next/server", () => ({
  after: (work: () => Promise<void>) => {
    if (!request.active) {
      throw new Error("`after` was called outside a request scope.");
    }
    request.scheduled.push(work);
  },
}));

import { mirrorTask, runAfterResponse } from "./mirror-task";

const task: Task = {
  id: "task-1",
  tenantId: "tenant-a",
  projectId: "project-1",
  title: "Draft homepage",
  description: "",
  status: "todo",
  assignee: null,
  mondayItemId: null,
  linearIssueId: null,
  createdAt: "2026-12-10T12:00:00.000Z",
  updatedAt: "2026-12-10T12:00:00.000Z",
};

afterEach(() => {
  request.active = false;
  request.scheduled = [];
});

describe("runAfterResponse", () => {
  it("schedules the work for after the response while a request is handled", async () => {
    request.active = true;
    const work = vi.fn(async () => undefined);

    await runAfterResponse(work);

    expect(work).not.toHaveBeenCalled();
    expect(request.scheduled).toHaveLength(1);
    await request.scheduled[0]!();
    expect(work).toHaveBeenCalledOnce();
  });

  it("runs the work right away outside a request", async () => {
    const work = vi.fn(async () => undefined);

    await runAfterResponse(work);

    expect(work).toHaveBeenCalledOnce();
    expect(request.scheduled).toEqual([]);
  });
});

describe("mirrorTask", () => {
  it("starts every mirror before any finishes, and never throws", async () => {
    const started: string[] = [];
    let release = () => undefined as void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slow = vi.fn(async () => {
      started.push("slow");
      await gate;
    });
    const failing = vi.fn(async () => {
      started.push("failing");
      release();
      throw new Error("Synthetic mirror failure");
    });

    await expect(mirrorTask(task, [slow, failing])).resolves.toBeUndefined();

    expect(started).toEqual(["slow", "failing"]);
  });

  it("mirrors the Task as stored when the mirrors start", async () => {
    request.active = true;
    const mirror = vi.fn(async (_task: Task) => undefined);
    const latest = { ...task, status: "done" as const };

    await mirrorTask(task, [mirror], async () => latest);
    await request.scheduled[0]!();

    expect(mirror).toHaveBeenCalledExactlyOnceWith(latest);
  });

  it("mirrors the saved copy when the Task cannot be read again, and nothing once it is gone", async () => {
    const mirror = vi.fn(async (_task: Task) => undefined);

    await mirrorTask(task, [mirror], async () => {
      throw new Error("Synthetic storage unavailable");
    });
    await mirrorTask(task, [mirror], async () => null);

    expect(mirror).toHaveBeenCalledExactlyOnceWith(task);
  });
});
