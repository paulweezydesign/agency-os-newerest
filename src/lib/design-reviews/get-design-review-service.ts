import { createMongooseAgentActionLogRepository } from "@/lib/agent-action-logs/mongoose-agent-action-log-repository";
import { connectMongo } from "@/lib/db/mongodb";
import { getFigmaClient } from "@/lib/figma/get-figma-client";
import { getProjectService } from "@/lib/projects/get-project-service";
import {
  createDesignReviewService,
  type DesignReviewService,
} from "./design-review-service";
import { createMongooseDesignReviewRepository } from "./mongoose-design-review-repository";

/**
 * Design reviews in MongoDB. Built on every call, like getFigmaClient(), so
 * nothing is held between requests.
 */
export const getDesignReviewService = async (): Promise<DesignReviewService> => {
  await connectMongo();
  const projects = await getProjectService();
  return createDesignReviewService({
    reviews: createMongooseDesignReviewRepository(),
    projects,
    figma: getFigmaClient(),
    actionLogs: createMongooseAgentActionLogRepository(),
  });
};
