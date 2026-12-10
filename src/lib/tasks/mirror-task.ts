import { after } from "next/server";
import type { Task } from "./schemas";

/** Mirrors a saved Task to one tracker. Never throws: failures go to that tracker's sync log. */
export type TaskMirror = (task: Task) => Promise<unknown>;

/**
 * Runs `work` once the response has been sent while a request is being
 * handled, and right away otherwise (tests, scripts), resolving when it has
 * finished. `after` can be called from Route Handlers and Server Actions and
 * throws outside a request scope:
 * https://nextjs.org/docs/15/app/api-reference/functions/after
 */
export const runAfterResponse = async (work: () => Promise<void>): Promise<void> => {
  try {
    after(work);
    return;
  } catch {
    // Not in a request, so nothing was scheduled.
  }
  await work();
};

/**
 * Mirrors a saved Task to trackers after the response, side by side. Each
 * mirror writes only its own tracker id, so neither can undo the other.
 * `reread` gives the Task as stored when the mirrors start, so a later save
 * that finished first is not overwritten by this older copy. Never throws.
 */
export const mirrorTask = (
  task: Task,
  mirrors: readonly TaskMirror[],
  reread?: (task: Task) => Promise<Task | null>,
): Promise<void> =>
  runAfterResponse(async () => {
    let latest: Task | null = task;
    if (reread) {
      latest = await reread(task).catch(() => task);
    }
    if (latest === null) return;
    const current = latest;
    await Promise.allSettled(mirrors.map((mirror) => mirror(current)));
  });
