import { connectMongo } from "@/lib/db/mongodb";
import { getProjectService } from "@/lib/projects/get-project-service";
import { createMongooseUatRepository } from "./mongoose-uat-repository";
import { createUatService, type UatService } from "./uat-service";

export const getUatService = async (): Promise<UatService> => {
  await connectMongo();
  const projects = await getProjectService();
  return createUatService({
    checklists: createMongooseUatRepository(),
    projects,
  });
};
