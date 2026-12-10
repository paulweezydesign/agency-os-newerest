import { mirrorTask, type TaskMirror } from "./mirror-task";
import type { TaskService } from "./task-service";

/**
 * Mirrors each saved Task to every tracker in `mirrors`, starting at once and
 * running beside the response, so a save never waits on a tracker. Fail-open:
 * the save has already happened, and each mirror logs its own failures. The
 * Task comes back as it was saved; a tracker link made by the mirror shows on
 * the next read.
 */
export const withTrackerMirrors = (
  service: TaskService,
  mirrors: readonly TaskMirror[],
): TaskService => {
  const mirror = (task: Parameters<TaskMirror>[0]) =>
    mirrorTask(task, mirrors, (saved) => service.get(saved.tenantId, saved.id));

  return {
    listByProject: service.listByProject,
    get: service.get,
    create: async (input) => {
      const created = await service.create(input);
      await mirror(created);
      return created;
    },
    update: async (input) => {
      const updated = await service.update(input);
      await mirror(updated);
      return updated;
    },
  };
};
