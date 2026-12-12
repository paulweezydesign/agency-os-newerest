import { AfterContext } from "next/dist/server/after/after-context";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Task } from "./schemas";

const request = vi.hoisted(() => ({
  active: false,
  handed: [] as unknown[],
  context: null as AfterContext | null,
}));
// Inside a request after() takes a promise or a function; outside one, it throws.
vi.mock("next/server", () => ({
  after: (task: Promise<unknown> | (() => unknown)) => {
    if (!request.active) {
      throw new Error("`after` was called outside a request scope.");
    }
    request.handed.push(task);
    request.context?.after(task);
  },
}));

import { mirrorTask, runBesideResponse } from "./mirror-task";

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

const isThenable = (value: unknown): value is PromiseLike<unknown> =>
  typeof (value as PromiseLike<unknown> | null)?.then === "function";

afterEach(() => {
  request.active = false;
  request.handed = [];
  request.context = null;
});

describe("runBesideResponse", () => {
  it("starts the work at once and hands the running promise to after() while a request is handled", async () => {
    request.active = true;
    let finish = () => undefined as void;
    let finished = false;
    const work = vi.fn(async () => {
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      finished = true;
    });

    await runBesideResponse(work);

    expect(work).toHaveBeenCalledOnce();
    expect(finished).toBe(false);
    expect(request.handed).toHaveLength(1);
    expect(typeof request.handed[0]).not.toBe("function");
    expect(isThenable(request.handed[0])).toBe(true);
    finish();
    await request.handed[0];
    expect(finished).toBe(true);
  });

  it("runs the work inline and waits for it outside a request", async () => {
    let finished = false;
    const work = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      finished = true;
    });

    await runBesideResponse(work);

    expect(work).toHaveBeenCalledOnce();
    expect(finished).toBe(true);
    expect(request.handed).toEqual([]);
  });

  it("still runs the work when the client disconnected before the call", async () => {
    request.active = true;
    const kept: Array<Promise<unknown>> = [];
    // Next.js listens for the response's `close` event; it has already fired, so it never comes again.
    request.context = new AfterContext({
      waitUntil: (promise) => {
        kept.push(promise);
      },
      onClose: () => undefined,
      onTaskError: undefined,
    });
    const mirror = vi.fn(async (_task: Task) => undefined);

    await mirrorTask(task, [mirror]);
    const outcome = await Promise.race([
      Promise.all(kept).then(() => "settled"),
      new Promise((resolve) => setTimeout(() => resolve("stranded"), 50)),
    ]);

    expect(outcome).toBe("settled");
    expect(mirror).toHaveBeenCalledExactlyOnceWith(task);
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
    await request.handed[0];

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
