import { randomUUID } from "node:crypto";
import type { AgentActionLogRepository } from "@/lib/agent-action-logs/agent-action-log-repository";
import { IntegrationNotConfiguredError } from "@/lib/integrations/errors";
import {
  parseFigmaFileKey,
  type FigmaClient,
} from "@/lib/figma/figma-client";
import {
  ProjectNotFoundError,
  type ProjectService,
} from "@/lib/projects/project-service";
import type { DesignReviewRepository } from "./design-review-repository";
import {
  annotateDesignReviewInputSchema,
  createDesignReviewInputSchema,
  decideDesignReviewInputSchema,
  type DesignReview,
} from "./schemas";

export class DesignReviewNotFoundError extends Error {
  constructor(message = "Design review not found") {
    super(message);
    this.name = "DesignReviewNotFoundError";
  }
}

export class DesignReviewStateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DesignReviewStateError";
  }
}

export class FigmaAttachError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "FigmaAttachError";
  }
}

export type DesignReviewService = {
  create: (input: {
    tenantId: string;
    projectId: string;
    title: string;
    assetUrl?: string;
    figmaUrl?: string;
    notes?: string;
    correlationId?: string;
  }) => Promise<DesignReview>;
  listByProject: (
    tenantId: string,
    projectId: string,
  ) => Promise<DesignReview[]>;
  annotate: (input: {
    tenantId: string;
    reviewId: string;
    annotation: string;
  }) => Promise<DesignReview>;
  decide: (input: {
    tenantId: string;
    projectId: string;
    reviewId: string;
    decision: "approve" | "reject";
    annotation?: string;
    decidedBy: string;
  }) => Promise<DesignReview>;
};

// The compare-and-set update in the repository only applies from these.
const undecided = ["pending", "annotated"] as const;

const assertUndecided = (review: DesignReview, message: string) => {
  if (!undecided.some((status) => status === review.status)) {
    throw new DesignReviewStateError(message);
  }
};

// The update matched nothing: either the review is gone or another request
// moved it on between the read and the write.
const readAfterMiss = async (
  reviews: DesignReviewRepository,
  tenantId: string,
  reviewId: string,
): Promise<DesignReview> => {
  const current = await reviews.getByTenantAndId(tenantId, reviewId);
  if (!current) {
    throw new DesignReviewNotFoundError();
  }
  return current;
};

export const createDesignReviewService = (deps: {
  reviews: DesignReviewRepository;
  projects: Pick<ProjectService, "get">;
  figma?: FigmaClient;
  actionLogs?: AgentActionLogRepository;
}): DesignReviewService => ({
  create: async ({
    tenantId,
    projectId,
    correlationId = randomUUID(),
    ...input
  }) => {
    const parsed = createDesignReviewInputSchema.parse(input);
    const project = await deps.projects.get(tenantId, projectId);
    if (!project) {
      throw new ProjectNotFoundError();
    }

    let figmaUrl = parsed.figmaUrl;
    let figmaFileKey: string | undefined;
    let figmaFileName: string | undefined;
    let assetUrl = parsed.assetUrl;

    if (figmaUrl) {
      if (!deps.figma) {
        throw new FigmaAttachError(
          "Figma client is not configured for design reviews",
        );
      }

      try {
        figmaFileKey = parseFigmaFileKey(figmaUrl);
        // The Figma client sets its own deadline and retries (ADR-0007).
        const file = await deps.figma.getFile({ fileKey: figmaFileKey });
        figmaFileName = file.name;
        assetUrl ??= figmaUrl;

        await deps.actionLogs?.append({
          tenantId,
          projectId,
          agentName: "design-review",
          toolName: "figma.getFile",
          input: { figmaUrl, fileKey: figmaFileKey },
          output: file,
          status: "success",
          correlationId,
        });
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Unknown Figma error";

        await deps.actionLogs?.append({
          tenantId,
          projectId,
          agentName: "design-review",
          toolName: "figma.getFile",
          input: { figmaUrl },
          output: { error: message },
          status: "error",
          correlationId,
        });

        // The cause lets findIntegrationError tell "not connected" from a refusal.
        throw new FigmaAttachError(
          error instanceof IntegrationNotConfiguredError
            ? `Failed to attach Figma file: ${message}`
            : `Failed to attach Figma file: ${message.replace(/\.$/, "")}. Fix the link or token and retry.`,
          { cause: error },
        );
      }
    }

    if (!assetUrl) {
      throw new FigmaAttachError("assetUrl or figmaUrl is required");
    }

    return deps.reviews.create({
      tenantId,
      projectId,
      title: parsed.title,
      assetUrl,
      figmaUrl,
      figmaFileKey,
      figmaFileName,
      notes: parsed.notes,
    });
  },
  listByProject: (tenantId, projectId) =>
    deps.reviews.listByProject(tenantId, projectId),
  annotate: async ({ tenantId, reviewId, annotation }) => {
    const parsed = annotateDesignReviewInputSchema.parse({ annotation });
    const existing = await deps.reviews.getByTenantAndId(tenantId, reviewId);
    if (!existing) {
      throw new DesignReviewNotFoundError();
    }
    assertUndecided(existing, `Cannot annotate a ${existing.status} review`);

    const updated = await deps.reviews.update(tenantId, reviewId, undecided, {
      status: "annotated",
      annotation: parsed.annotation,
    });
    if (!updated) {
      const current = await readAfterMiss(deps.reviews, tenantId, reviewId);
      throw new DesignReviewStateError(
        `Cannot annotate a ${current.status} review`,
      );
    }
    return updated;
  },
  decide: async ({ tenantId, projectId, reviewId, decision, annotation, decidedBy }) => {
    const parsed = decideDesignReviewInputSchema.parse({
      decision,
      annotation,
    });
    const existing = await deps.reviews.getByTenantAndId(tenantId, reviewId);
    // Check the authorized URL project before any state validation or mutation.
    if (!existing || existing.projectId !== projectId) {
      throw new DesignReviewNotFoundError();
    }
    assertUndecided(existing, `Review already ${existing.status}`);

    // An absent annotation keeps the stored one, including one written
    // after the read above.
    const updated = await deps.reviews.update(tenantId, reviewId, undecided, {
      status: parsed.decision === "approve" ? "approved" : "rejected",
      annotation: parsed.annotation,
      decidedBy,
      decidedAt: new Date().toISOString(),
    });
    if (!updated) {
      const current = await readAfterMiss(deps.reviews, tenantId, reviewId);
      throw new DesignReviewStateError(`Review already ${current.status}`);
    }
    return updated;
  },
});
