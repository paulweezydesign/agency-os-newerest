import { after } from "next/server";
import type { Task } from "./schemas";

/** Mirrors a saved Task to one tracker. Never throws: failures go to that tracker's sync log. */
export type TaskMirror = (task: Task) => Promise<unknown>;

/**
 * Starts `work` at once and, while a request is being handled, returns
 * without waiting for it: `after` keeps the running promise alive through
 * `waitUntil` beside the response. Outside a request (tests, scripts) `after`
 * throws, so the call waits for the work instead. A function given to `after`
 * would only run on the response's `close` event, which never comes for a
 * client that has already gone, so the work is never handed over unstarted:
 * https://nextjs.org/docs/15/app/api-reference/functions/after
 */
export const runBesideResponse = async (work: () => Promise<void>): Promise<void> => {
  const running = work();
  try {
    after(running);
    return;
  } catch {
    // Not in a request, so nothing keeps the work alive but this call.
  }
  await running;
};

/**
 * Mirrors a saved Task to trackers side by side, starting at once and running
 * beside the response. Each mirror writes only its own tracker id, so neither
 * can undo the other. `reread` gives the Task as stored when the mirrors
 * start, and a Task that is gone is not mirrored. The mirrors order pushes
 * themselves: one push at a time per Task and tracker sends the Task as
 * stored when it takes the Task's claim, and a push that finds another in
 * flight leaves the change to that one, which sends the Task again as stored
 * when it finishes. Never throws.
 */
export const mirrorTask = (
  task: Task,
  mirrors: readonly TaskMirror[],
  reread?: (task: Task) => Promise<Task | null>,
): Promise<void> =>
  runBesideResponse(async () => {
    let latest: Task | null = task;
    if (reread) {
      latest = await reread(task).catch(() => task);
    }
    if (latest === null) return;
    const current = latest;
    await Promise.allSettled(mirrors.map((mirror) => mirror(current)));
  });
