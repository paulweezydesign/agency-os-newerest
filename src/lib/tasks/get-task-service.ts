import { getProjectService } from "@/lib/projects/get-project-service";
import { connectMongo } from "@/lib/db/mongodb";
import { createMongooseAgentActionLogRepository } from "@/lib/agent-action-logs/mongoose-agent-action-log-repository";
import { getLinearRuntime } from "@/lib/linear/get-linear-runtime";
import { getMondayRuntime } from "@/lib/monday-sync/get-monday-runtime";
import { createMongooseTaskRepository } from "./mongoose-task-repository";
import { createTaskService, type TaskService } from "./task-service";
import { withTrackerMirrors } from "./with-tracker-mirrors";

/**
 * The Task service, mirroring each save to every connected tracker after the
 * response. Each mirror skips itself when its tracker is not connected and
 * never throws, so one tracker failing stops neither the other nor the save.
 */
export const getTaskService = async (): Promise<TaskService> => {
  await connectMongo();
  const projects = await getProjectService();
  const taskRepo = createMongooseTaskRepository();
  const base = createTaskService(
    taskRepo,
    projects,
    createMongooseAgentActionLogRepository(),
  );
  const [monday, linear] = await Promise.all([getMondayRuntime(), getLinearRuntime()]);
  return withTrackerMirrors(base, [monday.syncTask, linear.syncTask]);
};
