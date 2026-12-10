import { connectMongo } from "@/lib/db/mongodb";
import { getProjectService } from "@/lib/projects/get-project-service";
import {
  createChangeRequestService,
  type ChangeRequestService,
} from "./change-request-service";
import { createMongooseChangeRequestRepository } from "./mongoose-change-request-repository";

export const getChangeRequestService =
  async (): Promise<ChangeRequestService> => {
    await connectMongo();
    const projects = await getProjectService();
    return createChangeRequestService({
      changeRequests: createMongooseChangeRequestRepository(),
      projects,
    });
  };
